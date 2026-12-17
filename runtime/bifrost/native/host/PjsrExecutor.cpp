#include "PjsrExecutor.h"
#include "BifrostScripts.h"
#include "NativeOperations.h"
#include "ScriptData.h"

#include <pcl/Exception.h>
#include <pcl/MetaModule.h>
#include <pcl/Variant.h>

#include <stdexcept>

namespace bifrost {
namespace {

pcl::String HostString(const std::string& source) {
  return pcl::IsoString(source.c_str()).UTF8ToUTF16();
}

std::string ErrorText(const pcl::Exception& error) {
  return error.Message().ToUTF8().c_str();
}

std::string MakeNativeSuccessResponse(std::string_view id, std::string_view dataJson) {
  std::string out;
  out.reserve(dataJson.size() + 128);
  out += "{\"protocol\":";
  out += JsonEscapeString(generated::kProtocol);
  out += ",\"id\":";
  out += JsonEscapeString(id);
  out += ",\"outcome\":\"succeeded\",\"execution\":\"finished\",\"data\":";
  out += dataJson.empty() ? "null" : dataJson;
  out += '}';
  return out;
}

std::string MakeNativeErrorResponse(std::string_view id, std::string_view execution,
                                    std::string_view code, std::string_view message) {
  std::string out;
  out.reserve(code.size() + message.size() + 160);
  out += "{\"protocol\":";
  out += JsonEscapeString(generated::kProtocol);
  out += ",\"id\":";
  out += JsonEscapeString(id);
  out += ",\"outcome\":\"failed\",\"execution\":";
  out += JsonEscapeString(execution);
  out += ",\"error\":{\"code\":";
  out += JsonEscapeString(code.empty() ? "NATIVE_OPERATION_FAILED" : code);
  out += ",\"message\":";
  out += JsonEscapeString(message.empty() ? "Native PCL operation failed" : message);
  out += "}}";
  return out;
}

} // namespace

PjsrExecutor::PjsrExecutor(HostIdentity identity) : identity_(std::move(identity)) {
  for (const auto* chunk : generated::kScriptChunks) bundle_ += chunk;
}

std::string PjsrExecutor::Context(std::string_view id) const {
  return "{\"id\":" + JsonEscapeString(id) +
    ",\"runtime\":{\"version\":" + JsonEscapeString(generated::kVersion) +
    ",\"buildId\":" + JsonEscapeString(generated::kBuildId) +
    ",\"instanceId\":" + std::to_string(identity_.instanceId) +
    ",\"pid\":" + std::to_string(identity_.pid) +
    ",\"sessionId\":" + JsonEscapeString(identity_.sessionId) + "}}";
}

std::string PjsrExecutor::Execute(const QueuedRequest& request) const {
  try {
    // 1. Inspect request in pure C++: native.* operations bypass V8 completely (0 JS parses, 0 disk I/O).
    const auto inspected = InspectNativeRequest(
        request.rawRequestJson, request.id, identity_.sessionId, generated::kProtocol);
    if (inspected.kind == NativeRequestInspection::Kind::Rejected) {
      return MakeNativeErrorResponse(request.id, "not_started", inspected.errorCode, inspected.errorMessage);
    }
    if (inspected.kind == NativeRequestInspection::Kind::Ready) {
      const auto nativeRes = ExecuteNativeOperation(inspected.dispatchPayloadJson);
      return nativeRes.ok
          ? MakeNativeSuccessResponse(request.id, nativeRes.dataJson)
          : MakeNativeErrorResponse(request.id, "finished", nativeRes.errorCode, nativeRes.errorMessage);
    }

    // 2. Standard PJSR operations: single minified V8 dispatch returning the response JSON directly in memory.
    const auto reqLiteral = JsonEscapeString(request.rawRequestJson);
    const auto ctxJson = Context(request.id);
    std::string source;
    source.reserve(bundle_.size() + reqLiteral.size() + ctxJson.size() + 48);
    source += bundle_;
    source += "\nBifrostScripts.dispatchJson(";
    source += reqLiteral;
    source += ',';
    source += ctxJson;
    source += ");";
    const pcl::Variant result = pcl::Module->EvaluateScript(HostString(source), "JavaScript");
    const pcl::IsoString utf8 = result.ToString().ToUTF8();
    return std::string(utf8.c_str(), utf8.Length());
  } catch (const pcl::Exception& error) {
    throw std::runtime_error(ErrorText(error));
  }
}

bool PjsrExecutor::ValidateResponse(std::string_view source, std::string_view id) const {
  return ValidateReceiptNative(source, id, generated::kProtocol);
}

} // namespace bifrost
