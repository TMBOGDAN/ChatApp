#ifndef CHATWINDOW_H
#define CHATWINDOW_H

#include <QWidget>
#include <QJsonArray>
#include <QJsonObject>
#include <QSet>

namespace Ui {
class ChatWindow;
}

class ChatWindow : public QWidget
{
    Q_OBJECT

public:
    explicit ChatWindow(const QString &friendUsername, QWidget *parent = nullptr);
    ~ChatWindow();

private slots:
    void loadMessages(const QString &friendUsername, const QJsonArray &messages, const QString &requestId);
    void on_sendButton_clicked();
    void addMessage(const QJsonObject &msg);

private:
    Ui::ChatWindow *ui;
    QString friendUser;
    QSet<QString> renderedIds;
    QJsonArray pendingMessages;
    bool loadingHistory = true;
    QString historyRequestId;
    QString pendingText;
    bool awaitingDelivery = false;
};

#endif
