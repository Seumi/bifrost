#pragma once

#include <string>
#include <string_view>

namespace bifrost {

struct NativeOpResult {
  bool ok = false;
  std::string dataJson;
  std::string errorCode;
  std::string errorMessage;
};

struct NativeRequestInspection {
  enum class Kind { NotNative, Ready, Rejected };
  Kind kind = Kind::NotNative;
  std::string dispatchPayloadJson;
  std::string errorCode;
  std::string errorMessage;
};

// Pure C++ request envelope inspection for native.* operations (avoids any V8 round-trip for native ops).
NativeRequestInspection InspectNativeRequest(
    std::string_view requestJson,
    std::string_view expectedId,
    std::string_view expectedSessionId,
    std::string_view expectedProtocol);

// Pure C++ receipt envelope validation matching BifrostScripts.isResponse (eliminates V8 parse on every Finalize).
bool ValidateReceiptNative(
    std::string_view receiptJson,
    std::string_view expectedId,
    std::string_view expectedProtocol);

// Execute a validated native C++20 PCL operation.
NativeOpResult ExecuteNativeOperation(std::string_view payloadJson);

} // namespace bifrost
