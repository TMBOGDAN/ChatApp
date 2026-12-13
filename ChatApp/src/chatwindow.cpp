#include "chatwindow.h"
#include "ui_chatwindow.h"
#include "serverconnection.h"
#include "message.h"
#include <QDebug>
#include <QDateTime>

ChatWindow::ChatWindow(const QString &friendUsername, QWidget *parent)
    : QWidget(parent), ui(new Ui::ChatWindow), friendUser(friendUsername)
{
    ui->setupUi(this);

    ui->messageArea->setSpacing(4);
    ui->fiendUsernameLabel->setText(friendUser);

    connect(&ServerConnection::instance(), &ServerConnection::messagesReceived,
            this, &ChatWindow::loadMessages);

    connect(&ServerConnection::instance(), &ServerConnection::messageReceived,
            this, [this](const QJsonObject &msg) {
        if (awaitingDelivery && msg["sender_user"].toString() == ServerConnection::instance().getCurrentUsername()
            && msg["receiver_user"].toString() == friendUser && msg["content"].toString() == pendingText) {
            awaitingDelivery = false;
            ui->sendButton->setEnabled(true);
            if (ui->inputLine->text() == pendingText) ui->inputLine->clear();
        }
        addMessage(msg);
    });

    connect(&ServerConnection::instance(), &ServerConnection::messageSendFailed,
            this, [this](const QString &receiver) {
        if (receiver != friendUser) return;
        awaitingDelivery = false;
        ui->sendButton->setEnabled(true);
    });
    historyRequestId = ServerConnection::instance().getMessages(
        ServerConnection::instance().getCurrentUsername(), friendUser);
}

ChatWindow::~ChatWindow()
{
    delete ui;
}

void ChatWindow::addMessage(const QJsonObject &msg)
{
    QString sender = msg["sender_user"].toString();
    QString receiver = msg["receiver_user"].toString();
    QString text = msg["content"].toString();
    QString timeStr = msg["sent_at"].toString();

    QString myUser = ServerConnection::instance().getCurrentUsername();

    bool isChatMessage = (sender == friendUser && receiver == myUser) ||
                         (sender == myUser && receiver == friendUser);

    if (!isChatMessage) {
        return;
    }

    if (text.trimmed().isEmpty()) return;
    if (loadingHistory) {
        pendingMessages.append(msg);
        return;
    }
    const QString id = msg["id"].toVariant().toString();
    if (!id.isEmpty() && renderedIds.contains(id)) return;
    if (!id.isEmpty()) renderedIds.insert(id);

    QDateTime messageTime = QDateTime::fromString(timeStr, Qt::ISODateWithMs).toLocalTime();
    QString displayTime;
    if (messageTime.date() == QDate::currentDate())
        displayTime = messageTime.toString("hh:mm");
    else
        displayTime = messageTime.toString("dd.MM.yyyy hh:mm");

    QListWidgetItem *item = new QListWidgetItem(ui->messageArea);
    Message *messageWidget = new Message();

    bool isMine = (sender == myUser);
    messageWidget->setIsMe(isMine);
    messageWidget->setMessage(text);
    messageWidget->setTime(displayTime);
    messageWidget->adjustSize();

    item->setSizeHint(messageWidget->sizeHint());
    ui->messageArea->setItemWidget(item, messageWidget);
    ui->messageArea->scrollToBottom();
}

void ChatWindow::loadMessages(const QString &friendUsername, const QJsonArray &messages, const QString &requestId)
{
    if (friendUsername != friendUser || requestId != historyRequestId) return;
    loadingHistory = false;
    ui->messageArea->clear();
    renderedIds.clear();

    for (const QJsonValue &value : messages) {
        addMessage(value.toObject());
    }
    const QJsonArray pending = pendingMessages;
    pendingMessages = QJsonArray();
    for (const QJsonValue &value : pending) addMessage(value.toObject());
}

void ChatWindow::on_sendButton_clicked()
{
    QString text = ui->inputLine->text();
    if (awaitingDelivery || text.trimmed().isEmpty() || text.size() > 4096)
        return;
    if (ServerConnection::instance().sendMessage(text, friendUser)) {
        pendingText = text;
        awaitingDelivery = true;
        ui->sendButton->setEnabled(false);
    }
}
