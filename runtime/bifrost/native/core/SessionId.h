#pragma once

#include <array>
#include <cstdint>
#include <random>
#include <string>

namespace bifrost {

inline std::string EncodeSessionId(const std::array<std::uint32_t, 4>& words) {
  constexpr const char* hex = "0123456789abcdef";
  std::string result;
  result.reserve(32);
  for (auto word : words) {
    for (int shift = 28; shift >= 0; shift -= 4) result += hex[(word >> shift) & 15];
  }
  return result;
}

// Startup-cycle correlation identifier; not an authorization credential or security sandbox boundary.
inline std::string NewSessionId() {
  std::random_device random;
  std::array<std::uint32_t, 4> words{};
  for (auto& word : words) word = random();
  return EncodeSessionId(words);
}

} // namespace bifrost
