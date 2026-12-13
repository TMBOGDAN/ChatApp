#include "serverconnection.h"
#include <QJsonDocument>
#include <QUuid>
#include <QCoreApplication>

ServerConnection& ServerConnection::instance()
{
    static auto *instance = new ServerConnection(QCoreApplication::instance());
    return *instance;
}

ServerConnection::ServerConnection(QObject *parent) : QObject(parent)
{
    connect(&socket, &QWebSocket::textMessageReceived,
            this, &ServerConnection::onTextMessageReceived);
    connect(&socket, &QWebSocket::disconnected, this, [this]() {
        const bool wasLoggedIn = isLoggedIn;
        isLoggedIn = false;
        currentUser = User();
        if (wasLoggedIn) emit connectionLost();
    });
    connect(&socket, &QWebSocket::errorOccurred, this, [this](QAbstractSocket::SocketError) {
        emit requestError(socket.errorString());
    });
}

void ServerConnection::connectToServer()
{
    if (socket.state() == QAbstractSocket::UnconnectedState)
        socket.open(QUrl(qEnvironmentVariable("CHATAPP_SERVER_URL", "ws://127.0.0.1:8080")));
}

ServerConnection::~ServerConnection()
{
    // QWebSocket can emit during destruction; stop callbacks before user state is destroyed.
    QObject::disconnect(&socket, nullptr, this, nullptr);
    socket.abort();
}

bool ServerConnection::sendJson(const QJsonObject &json)
{
    if (socket.state() != QAbstractSocket::ConnectedState) {
        connectToServer();
        emit requestError("The server is disconnected. Check the server and try again.");
        return false;
    }
    return socket.sendTextMessage(QJsonDocument(json).toJson(QJsonDocument::Compact)) >= 0;
}

void ServerConnection::sendLogin(const QString &email, const QString &password)
{
    if (!sendJson({{"type", "login"}, {"email", email}, {"password", password}}))
        emit loginResult(false, "Cannot sign in while disconnected. Please try again.");
}

void ServerConnection::sendRegister(const QString &email, const QString &password, const QString &username)
{
    if (!sendJson({{"type", "register"}, {"email", email}, {"password", password}, {"username", username}}))
        emit registerResult(false, "Cannot register while disconnected. Please try again.");
}

bool ServerConnection::sendMessage(const QString &text, const QString &receiver)
{
    if (!isLoggedIn) return false;
    return sendJson({{"type", "message"}, {"sender_username", currentUser.getUsername()},
                     {"receiver_username", receiver}, {"text", text}});
}

QString ServerConnection::getMessages(const QString &myUser, const QString &friendUser)
{
    const QString requestId = QUuid::createUuid().toString(QUuid::WithoutBraces);
    if (isLoggedIn) sendJson({{"type", "get_messages"}, {"myUser", myUser},
                             {"friendUser", friendUser}, {"requestId", requestId}});
    return requestId;
}

void ServerConnection::saveSession(const QString &myUser, const QString &friendUser)
{
    if (isLoggedIn) sendJson({{"type", "save_session"}, {"myUser", myUser}, {"friendUser", friendUser}});
}

void ServerConnection::logout()
{
    if (isLoggedIn) sendJson({{"type", "logout"}});
    isLoggedIn = false;
    currentUser = User();
}

void ServerConnection::getFriends()
{
    if (isLoggedIn) sendJson({{"type", "get_friends"}, {"user_id", currentUser.getId()}});
}

void ServerConnection::getFriendRequests()
{
    if (isLoggedIn) sendJson({{"type", "get_friend_requests"}, {"user_id", currentUser.getId()}});
}

void ServerConnection::sendFriendRequest(const QString &sender, const QString &receiver)
{
    if (isLoggedIn) sendJson({{"type", "friend request"}, {"sender_user", sender}, {"receiver_user", receiver}});
}

void ServerConnection::respondFriendRequest(const QString &requester, const QString &responder, bool accepted)
{
    if (isLoggedIn) sendJson({{"type", "friend request response"}, {"requester_username", requester},
                             {"responder_username", responder}, {"accepted", accepted}});
}

void ServerConnection::onTextMessageReceived(const QString &message)
{
    const QJsonDocument doc = QJsonDocument::fromJson(message.toUtf8());
    if (!doc.isObject()) return;
    const QJsonObject obj = doc.object();
    const QString type = obj["type"].toString();
    const bool success = obj["success"].toBool();
    const QString detail = obj["message"].toString();

    if (type == "login_result") {
        isLoggedIn = success;
        currentUser = User();
        if (success) {
            const QJsonObject user = obj["user"].toObject();
            currentUser = User(user["username"].toString(), user["id"].toInt(),
                               user["email"].toString(), "online");
        }
        emit loginResult(success, detail);
    } else if (type == "register") {
        emit registerResult(success, detail);
    } else if (!isLoggedIn) {
        return;
    } else if (type == "friend request result") {
        emit friendRequestResult(success, detail);
    } else if (type == "friend_request_response_result") {
        emit friendRequestResponseResult(success, detail);
    } else if (type == "get_friend_requests_result" && success) {
        emit friendRequestsReceived(obj["friend_requests"].toArray());
    } else if (type == "friend_requests_changed") {
        getFriendRequests();
    } else if (type == "friends_changed") {
        getFriends();
    } else if (type == "get_friends_result" && success) {
        QStringList friends;
        for (const QJsonValue &value : obj["friends"].toArray()) friends.append(value.toString());
        emit friendsReceived(friends);
    } else if (type == "message") {
        emit messageReceived(obj);
    } else if (type == "messages_list") {
        emit messagesReceived(obj["friendUser"].toString(), obj["messages"].toArray(), obj["requestId"].toString());
        if (!success) emit requestError(detail);
    } else if (type == "message_result" && !success) {
        emit messageSendFailed(obj["receiver_username"].toString());
        emit requestError(detail);
    } else if (obj.contains("success") && !success) {
        emit requestError(detail);
    }
}
