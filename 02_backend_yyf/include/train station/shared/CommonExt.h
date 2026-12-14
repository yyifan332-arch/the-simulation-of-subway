#ifndef TRAIN_STATION_COMMONEXT_H
#define TRAIN_STATION_COMMONEXT_H

#include "../../Common/Common.h"

#include <sstream>
#include <string>

inline std::string IntToStr(int value)
{
    std::ostringstream output;
    output << value;
    return output.str();
}

inline std::string EscapeJsonString(const std::string& value)
{
    std::ostringstream output;
    for (size_t i = 0; i < value.size(); ++i)
    {
        const unsigned char ch = static_cast<unsigned char>(value[i]);
        switch (ch)
        {
        case '"': output << "\\\""; break;
        case '\\': output << "\\\\"; break;
        case '\b': output << "\\b"; break;
        case '\f': output << "\\f"; break;
        case '\n': output << "\\n"; break;
        case '\r': output << "\\r"; break;
        case '\t': output << "\\t"; break;
        default:
            if (ch < 0x20)
            {
                const char* hex = "0123456789abcdef";
                output << "\\u00" << hex[(ch >> 4) & 0x0f] << hex[ch & 0x0f];
            }
            else output << static_cast<char>(ch);
            break;
        }
    }
    return output.str();
}

#endif // TRAIN_STATION_COMMONEXT_H
