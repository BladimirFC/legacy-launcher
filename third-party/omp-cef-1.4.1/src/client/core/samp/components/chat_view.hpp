#pragma once

class IChatView
{
public:
    virtual ~IChatView() = default;

    virtual void Clear() = 0;
    virtual void SuppressMessages(bool suppress) = 0;
};
