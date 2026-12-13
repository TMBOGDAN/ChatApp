#include <QtTest>
#include <QWebSocketServer>
#include <QWebSocket>
#include <QJsonDocument>
#include <QListWidget>
#include <QLineEdit>
#include <QPushButton>
#include <QLabel>
#include "serverconnection.h"
#include "chatwindow.h"
#include "friendrequestitem.h"
#include "message.h"

class ClientTest : public QObject
{
    Q_OBJECT
    QWebSocketServer server{"test", QWebSocketServer::NonSecureMode};
    QWebSocket *peer = nullptr;
    QList<QJsonObject> received;

    void reply(const QJsonObject &message) {
        peer->sendTextMessage(QJsonDocument(message).toJson(QJsonDocument::Compact));
    }

private slots:
    void initTestCase() {
        QVERIFY(server.listen(QHostAddress::LocalHost, 0));
        qputenv("CHATAPP_SERVER_URL", QString("ws://127.0.0.1:%1").arg(server.serverPort()).toUtf8());
        ServerConnection::instance().connectToServer();
        QTRY_VERIFY(server.hasPendingConnections());
        peer = server.nextPendingConnection();
        connect(peer, &QWebSocket::textMessageReceived, this, [this](const QString &raw) {
            received.append(QJsonDocument::fromJson(raw.toUtf8()).object());
        });
    }

    void init() {
        received.clear();
        reply({{"type", "login_result"}, {"success", true},
               {"user", QJsonObject{{"id", 1}, {"username", "alice"}, {"email", "alice@example.com"}}}});
        QTRY_VERIFY(ServerConnection::instance().isUserLoggedIn());
    }

    void cleanup() {
        ServerConnection::instance().logout();
        QTRY_VERIFY(!received.isEmpty() && received.last()["type"] == "logout");
        QVERIFY(ServerConnection::instance().getCurrentUsername().isEmpty());
    }

    void registrationResponse() {
        auto &connection = ServerConnection::instance();
        QSignalSpy result(&connection, &ServerConnection::registerResult);
        connection.sendRegister("new@example.com", "password", "new");
        QTRY_COMPARE(received.size(), 1);
        QCOMPARE(received.last()["type"].toString(), "register");
        reply({{"type", "register"}, {"success", true}, {"message", "Created"}});
        QTRY_COMPARE(result.size(), 1);
        QCOMPARE(result.first()[0].toBool(), true);
    }

    void friendRequestProtocolAndResponses() {
        auto &connection = ServerConnection::instance();
        QSignalSpy sent(&connection, &ServerConnection::friendRequestResult);
        QSignalSpy requests(&connection, &ServerConnection::friendRequestsReceived);
        QSignalSpy response(&connection, &ServerConnection::friendRequestResponseResult);
        connection.sendFriendRequest("alice", "bob");
        connection.getFriendRequests();
        connection.respondFriendRequest("bob", "alice", true);
        QTRY_COMPARE(received.size(), 3);
        QCOMPARE(received[0]["type"].toString(), "friend request");
        QCOMPARE(received[0]["sender_user"].toString(), "alice");
        QCOMPARE(received[0]["receiver_user"].toString(), "bob");
        QCOMPARE(received[1]["user_id"].toInt(), 1);
        QCOMPARE(received[2]["type"].toString(), "friend request response");
        QCOMPARE(received[2]["accepted"].toBool(), true);
        reply({{"type", "friend request result"}, {"success", true}});
        reply({{"type", "get_friend_requests_result"}, {"success", true},
               {"friend_requests", QJsonArray{QJsonObject{{"username", "bob"}}}}});
        reply({{"type", "friend_request_response_result"}, {"success", true}});
        QTRY_COMPARE(sent.size(), 1);
        QTRY_COMPARE(requests.size(), 1);
        QTRY_COMPARE(response.size(), 1);
        QCOMPARE(requests.first()[0].toJsonArray().first().toObject()["username"].toString(), "bob");
    }

    void acceptClickSendsExactlyOneRequest() {
        FriendRequestItem item;
        item.setUsername("bob");
        item.setRequesterId(2);
        connect(&item, &FriendRequestItem::accepted, this, [](int) {
            ServerConnection::instance().respondFriendRequest("bob", "alice", true);
        });
        auto *button = item.findChild<QPushButton*>("acceptButton");
        QVERIFY(button);
        button->click();
        // A subsequent request acts as a barrier after every click handler.
        ServerConnection::instance().getFriends();
        QTRY_VERIFY(!received.isEmpty() && received.last()["type"] == "get_friends");
        QCOMPARE(received.size(), 2);
        QCOMPARE(received.first()["type"].toString(), "friend request response");
    }

    void conversationHistoryAndAcknowledgements() {
        ChatWindow chat("bob");
        auto *list = chat.findChild<QListWidget*>("messageArea");
        auto *input = chat.findChild<QLineEdit*>("inputLine");
        auto *button = chat.findChild<QPushButton*>("sendButton");
        QVERIFY(list && input && button);
        QTRY_COMPARE(received.size(), 1);
        QCOMPARE(received.first()["type"].toString(), "get_messages");
        const QString requestId = received.first()["requestId"].toString();
        QVERIFY(!requestId.isEmpty());
        const QJsonObject message{{"type", "message"}, {"id", "1"},
            {"sender_user", "bob"}, {"receiver_user", "alice"},
            {"content", "<b>hello</b>"}, {"sent_at", "2026-01-01T10:00:00.000Z"}};
        QSignalSpy live(&ServerConnection::instance(), &ServerConnection::messageReceived);
        reply(message);
        QTRY_COMPARE(live.size(), 1);
        QCOMPARE(list->count(), 0);
        reply({{"type", "messages_list"}, {"success", true}, {"friendUser", "bob"},
               {"requestId", requestId}, {"messages", QJsonArray{message}}});
        QTRY_COMPARE(list->count(), 1); // live delivery also present in history is deduplicated
        reply({{"type", "messages_list"}, {"success", true}, {"friendUser", "eve"}, {"messages", QJsonArray{}}});
        reply({{"type", "messages_list"}, {"success", true}, {"friendUser", "bob"},
               {"requestId", "a-previous-chat-window"}, {"messages", QJsonArray{}}});
        reply(message);
        QTRY_COMPARE(live.size(), 2);
        QCOMPARE(list->count(), 1); // unrelated history cannot clear this conversation
        auto *bubble = qobject_cast<Message*>(list->itemWidget(list->item(0)));
        QVERIFY(bubble);
        auto *label = bubble->findChild<QLabel*>("messageLabel");
        QCOMPARE(label->textFormat(), Qt::PlainText);
        QCOMPARE(label->text(), "<b>hello</b>");

        input->setText("   ");
        button->click();
        input->setText("outgoing");
        button->click();
        QTRY_COMPARE(received.size(), 2);
        QCOMPARE(list->count(), 1); // display only after the server persists and acknowledges
        QCOMPARE(received.last()["text"].toString(), "outgoing");
        QCOMPARE(input->text(), "outgoing");
        reply({{"type", "message"}, {"id", "2"}, {"sender_user", "alice"},
               {"receiver_user", "bob"}, {"content", "outgoing"}, {"sent_at", "2026-01-01T11:00:00.000Z"}});
        QTRY_COMPARE(list->count(), 2);
        QVERIFY(input->text().isEmpty());
        input->setText("keep this draft");
        button->click();
        QTRY_COMPARE(received.size(), 3);
        reply({{"type", "message_result"}, {"success", false},
               {"receiver_username", "bob"}, {"message", "Server error"}});
        QTRY_VERIFY(button->isEnabled());
        QCOMPARE(input->text(), "keep this draft");
    }

    void requestFailuresAreVisible() {
        QSignalSpy errors(&ServerConnection::instance(), &ServerConnection::requestError);
        reply({{"type", "message_result"}, {"success", false}, {"message", "Server error"}});
        QTRY_COMPARE(errors.size(), 1);
        QCOMPARE(errors.first()[0].toString(), "Server error");
    }

    void cleanupTestCase() {
        peer->close();
        QTRY_COMPARE(peer->state(), QAbstractSocket::UnconnectedState);
        delete peer;
        peer = nullptr;
        server.close();
    }
};

QTEST_MAIN(ClientTest)
#include "client_test.moc"
