cmake_minimum_required(VERSION 3.16)

project(ChatApp VERSION 0.1 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)


set(CMAKE_AUTOUIC ON)
set(CMAKE_AUTOMOC ON)
set(CMAKE_AUTORCC ON)


set(CMAKE_AUTOUIC_SEARCH_PATHS
    ${CMAKE_CURRENT_SOURCE_DIR}/ui
)

find_package(Qt6 6.5 REQUIRED COMPONENTS
    Core
    Widgets
    WebSockets
)

qt_add_library(ChatAppCore STATIC
    # src
    src/mainwindow.cpp
    src/loginwindow.cpp
    src/chatwindow.cpp
    src/profilewidget.cpp
    src/serverconnection.cpp
    src/user.cpp
    src/friendmanage.cpp
    src/friendrequestitem.cpp
    src/friendwidget.cpp
    src/message.cpp
    src/friendsmanage.cpp

    # headers
    headers/mainwindow.h
    headers/loginwindow.h
    headers/chatwindow.h
    headers/profilewidget.h
    headers/serverconnection.h
    headers/user.h
    headers/friendmanage.h
    headers/friendrequestitem.h
    headers/friendwidget.h
    headers/message.h
    headers/friendsmanage.h

    # ui
    ui/mainwindow.ui
    ui/loginwindow.ui
    ui/chatwindow.ui
    ui/profilewidget.ui
    ui/friendmanage.ui
    ui/friendrequestitem.ui
    ui/friendwidget.ui
    ui/message.ui
    ui/friendsmanage.ui
)


target_include_directories(ChatAppCore PUBLIC
    ${CMAKE_CURRENT_SOURCE_DIR}/headers
)

target_link_libraries(ChatAppCore PUBLIC
    Qt6::Core
    Qt6::Widgets
    Qt6::WebSockets
)

qt_add_executable(ChatApp WIN32 MANUAL_FINALIZATION main.cpp)
target_link_libraries(ChatApp PRIVATE ChatAppCore)
qt_finalize_executable(ChatApp)

include(CTest)
if(BUILD_TESTING)
    find_package(Qt6 6.5 REQUIRED COMPONENTS Test)
    qt_add_executable(ChatAppTests tests/client_test.cpp)
    target_link_libraries(ChatAppTests PRIVATE ChatAppCore Qt6::Test)
    add_test(NAME ChatAppClient COMMAND ChatAppTests)
    set_tests_properties(ChatAppClient PROPERTIES ENVIRONMENT "QT_QPA_PLATFORM=offscreen")
endif()
