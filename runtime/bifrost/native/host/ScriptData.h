#pragma once

#include <filesystem>
#include <string>
#include <string_view>

namespace bifrost {

// Pass script arguments as JSON strings rather than interpolating user-supplied JavaScript expressions.
inline std::string JsonString(std::string_view text) {
  std::string result = "\"";
  constexpr const char* hex = "0123456789abcdef";
  for (unsigned char value : text) {
    if (value == '"' || value == '\\') {
      result += '\\';
      result += static_cast<char>(value);
    } else if (value < 0x20) {
      result += "\\u00";
      result += hex[value >> 4];
      result += hex[value & 15];
    } else result += static_cast<char>(value);
  }
  return result + '"';
}

inline std::filesystem::path PathFromUtf8(std::string_view text) {
  std::u8string bytes;
  bytes.reserve(text.size());
  for (unsigned char value : text) bytes.push_back(static_cast<char8_t>(value));
  return std::filesystem::path(bytes);
}

inline std::string Utf8Path(const std::filesystem::path& path) {
  const auto bytes = path.u8string();
  return {reinterpret_cast<const char*>(bytes.data()), bytes.size()};
}

} // namespace bifrost
