#pragma once

// Keep chat entries intact. Restore only the current chat instance.
template<class Chat>
class ChatVisibilityState {
public:
    void Update(Chat* chat, bool suppress) {
        if (chat != current_) {
            current_ = chat;
            held_ = false;
        }
        if (!chat) return;
        if (suppress) {
            if (!held_) {
                saved_ = chat->m_nMode;
                held_ = true;
            }
            if (chat->m_nMode != Chat::DISPLAY_MODE_OFF) {
                chat->m_nMode = Chat::DISPLAY_MODE_OFF;
                chat->m_bRedraw = 1;
            }
        } else if (held_) {
            chat->m_nMode = saved_;
            chat->m_bRedraw = 1;
            held_ = false;
        }
    }
private:
    Chat* current_ = nullptr;
    int saved_ = 0;
    bool held_ = false;
};
