#pragma once

#include "samp/components/chat_view.hpp"
#include "samp/components/chat_visibility.hpp"

#include <sampapi/0.3.7-R5-1/CChat.h>

class ChatView_R5 : public IChatView
{
public:
    ChatView_R5() = default;
    ~ChatView_R5() override = default;

    void Clear() override;
    void SuppressMessages(bool suppress) override;

private:
    sampapi::v037r5::CChat* GetChat() const;
    ChatVisibilityState<sampapi::v037r5::CChat> visibility_;
};
