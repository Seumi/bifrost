#include "NativeOperations.h"
#include "ScriptData.h"
#include "core/ScientificMetrics.h"
#include "core/StarArtifactAudit.h"

#include <pcl/Bitmap.h>
#include <pcl/HistogramTransformation.h>
#include <pcl/Image.h>
#include <pcl/ImageVariant.h>
#include <pcl/ImageWindow.h>
#include <pcl/PSFEstimator.h>
#include <pcl/PSFFit.h>
#include <pcl/Process.h>
#include <pcl/ProcessParameter.h>
#include <pcl/Variant.h>
#include <pcl/View.h>

#include <algorithm>
#include <cmath>
#include <cctype>
#include <cstdint>
#include <iomanip>
#include <limits>
#include <locale>
#include <optional>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

namespace bifrost {
namespace {

// --- Minimal read-only JSON reader (parses flat argument payloads already strictly validated by V8) ---

class JsonCursor {
public:
  explicit JsonCursor(std::string_view src) : src_(src) {}

  void SkipWs() {
    while (pos_ < src_.size() && std::isspace(static_cast<unsigned char>(src_[pos_]))) ++pos_;
  }

  bool Consume(char ch) {
    SkipWs();
    if (pos_ < src_.size() && src_[pos_] == ch) {
      ++pos_;
      return true;
    }
    return false;
  }

  char Peek() {
    SkipWs();
    return pos_ < src_.size() ? src_[pos_] : '\0';
  }

  std::string ReadString() {
    SkipWs();
    if (pos_ >= src_.size() || src_[pos_] != '"') throw std::runtime_error("expected JSON string");
    ++pos_;
    std::string out;
    while (pos_ < src_.size()) {
      char c = src_[pos_++];
      if (c == '"') return out;
      if (static_cast<unsigned char>(c) < 0x20) throw std::runtime_error("unescaped control character in JSON string");
      if (c == '\\') {
        if (pos_ >= src_.size()) throw std::runtime_error("unterminated escape");
        char e = src_[pos_++];
        switch (e) {
          case '"': out.push_back('"'); break;
          case '\\': out.push_back('\\'); break;
          case '/': out.push_back('/'); break;
          case 'b': out.push_back('\b'); break;
          case 'f': out.push_back('\f'); break;
          case 'n': out.push_back('\n'); break;
          case 'r': out.push_back('\r'); break;
          case 't': out.push_back('\t'); break;
          case 'u': {
            if (pos_ + 4 > src_.size()) throw std::runtime_error("invalid unicode escape");
            unsigned code = 0;
            for (int i = 0; i < 4; ++i) {
              char h = src_[pos_++];
              code <<= 4;
              if (h >= '0' && h <= '9') code |= static_cast<unsigned>(h - '0');
              else if (h >= 'a' && h <= 'f') code |= static_cast<unsigned>(h - 'a' + 10);
              else if (h >= 'A' && h <= 'F') code |= static_cast<unsigned>(h - 'A' + 10);
              else throw std::runtime_error("invalid hex in unicode escape");
            }
            if (code < 0x80) {
              out.push_back(static_cast<char>(code));
            } else if (code < 0x800) {
              out.push_back(static_cast<char>(0xC0 | (code >> 6)));
              out.push_back(static_cast<char>(0x80 | (code & 0x3F)));
            } else {
              out.push_back(static_cast<char>(0xE0 | (code >> 12)));
              out.push_back(static_cast<char>(0x80 | ((code >> 6) & 0x3F)));
              out.push_back(static_cast<char>(0x80 | (code & 0x3F)));
            }
            break;
          }
          default: throw std::runtime_error("invalid escape sequence in JSON string");
        }
      } else {
        out.push_back(c);
      }
    }
    throw std::runtime_error("unterminated JSON string");
  }

  // Strictly validate RFC 8259 JSON number grammar without std::stod range overflow.
  std::string_view SkipNumber() {
    SkipWs();
    const std::size_t start = pos_;
    if (pos_ < src_.size() && src_[pos_] == '-') ++pos_;
    if (pos_ >= src_.size()) throw std::runtime_error("expected JSON number");
    if (src_[pos_] == '0') {
      ++pos_;
    } else if (src_[pos_] >= '1' && src_[pos_] <= '9') {
      while (pos_ < src_.size() && src_[pos_] >= '0' && src_[pos_] <= '9') ++pos_;
    } else {
      throw std::runtime_error("invalid JSON number");
    }
    if (pos_ < src_.size() && src_[pos_] == '.') {
      ++pos_;
      if (pos_ >= src_.size() || src_[pos_] < '0' || src_[pos_] > '9')
        throw std::runtime_error("invalid JSON fraction");
      while (pos_ < src_.size() && src_[pos_] >= '0' && src_[pos_] <= '9') ++pos_;
    }
    if (pos_ < src_.size() && (src_[pos_] == 'e' || src_[pos_] == 'E')) {
      ++pos_;
      if (pos_ < src_.size() && (src_[pos_] == '+' || src_[pos_] == '-')) ++pos_;
      if (pos_ >= src_.size() || src_[pos_] < '0' || src_[pos_] > '9')
        throw std::runtime_error("invalid JSON exponent");
      while (pos_ < src_.size() && src_[pos_] >= '0' && src_[pos_] <= '9') ++pos_;
    }
    return src_.substr(start, pos_ - start);
  }

  double ReadNumber() {
    const auto token = SkipNumber();
    return std::stod(std::string(token));
  }

  bool ReadBool() {
    SkipWs();
    if (src_.substr(pos_, 4) == "true") { pos_ += 4; return true; }
    if (src_.substr(pos_, 5) == "false") { pos_ += 5; return false; }
    throw std::runtime_error("expected JSON boolean");
  }

  std::string_view CaptureValue() {
    SkipWs();
    std::size_t start = pos_;
    SkipValue();
    return src_.substr(start, pos_ - start);
  }

  void SkipValue(int depth = 0) {
    if (depth > 64) throw std::runtime_error("JSON nesting depth exceeded");
    char c = Peek();
    if (c == '"') { (void)ReadString(); return; }
    if (c == '{') {
      ++pos_;
      if (Consume('}')) return;
      do {
        (void)ReadString();
        if (!Consume(':')) throw std::runtime_error("expected ':'");
        SkipValue(depth + 1);
      } while (Consume(','));
      if (!Consume('}')) throw std::runtime_error("expected '}'");
      return;
    }
    if (c == '[') {
      ++pos_;
      if (Consume(']')) return;
      do { SkipValue(depth + 1); } while (Consume(','));
      if (!Consume(']')) throw std::runtime_error("expected ']'");
      return;
    }
    if (src_.substr(pos_, 4) == "true") { pos_ += 4; return; }
    if (src_.substr(pos_, 5) == "false") { pos_ += 5; return; }
    if (src_.substr(pos_, 4) == "null") { pos_ += 4; return; }
    (void)SkipNumber();
  }

private:
  std::string_view src_;
  std::size_t pos_ = 0;
};

std::optional<std::string_view> FindField(std::string_view objJson, std::string_view wantedKey) {
  JsonCursor cur(objJson);
  if (!cur.Consume('{')) return std::nullopt;
  if (cur.Consume('}')) return std::nullopt;
  do {
    std::string key = cur.ReadString();
    if (!cur.Consume(':')) throw std::runtime_error("invalid JSON object");
    std::string_view val = cur.CaptureValue();
    if (key == wantedKey) return val;
  } while (cur.Consume(','));
  return std::nullopt;
}

std::optional<std::string> GetOptString(std::string_view objJson, std::string_view key) {
  auto raw = FindField(objJson, key);
  if (!raw || raw->empty() || (*raw)[0] == 'n') return std::nullopt;
  JsonCursor cur(*raw);
  return cur.ReadString();
}

bool GetBoolOr(std::string_view objJson, std::string_view key, bool fallback) {
  auto raw = FindField(objJson, key);
  if (!raw || raw->empty() || (*raw)[0] == 'n') return fallback;
  JsonCursor cur(*raw);
  return cur.ReadBool();
}

int GetIntOr(std::string_view objJson, std::string_view key, int fallback) {
  auto raw = FindField(objJson, key);
  if (!raw || raw->empty() || (*raw)[0] == 'n') return fallback;
  JsonCursor cur(*raw);
  return static_cast<int>(std::llround(cur.ReadNumber()));
}

double GetDoubleOr(std::string_view objJson, std::string_view key, double fallback) {
  auto raw = FindField(objJson, key);
  if (!raw || raw->empty() || (*raw)[0] == 'n') return fallback;
  JsonCursor cur(*raw);
  return cur.ReadNumber();
}

std::optional<std::array<int, 4>> GetOptRect(std::string_view objJson, std::string_view key) {
  auto raw = FindField(objJson, key);
  if (!raw || raw->empty() || (*raw)[0] == 'n') return std::nullopt;
  JsonCursor cur(*raw);
  if (!cur.Consume('[')) return std::nullopt;
  std::array<int, 4> r{};
  for (int i = 0; i < 4; ++i) {
    if (i > 0 && !cur.Consume(',')) throw std::runtime_error("rect must have 4 elements");
    r[static_cast<std::size_t>(i)] = static_cast<int>(std::llround(cur.ReadNumber()));
  }
  cur.Consume(']');
  return r;
}

std::vector<std::pair<double, double>> GetPointPairs(std::string_view objJson, std::string_view key,
                                                     std::string_view k1, std::string_view k2) {
  std::vector<std::pair<double, double>> out;
  auto raw = FindField(objJson, key);
  if (!raw || raw->empty() || (*raw)[0] != '[') return out;
  JsonCursor cur(*raw);
  cur.Consume('[');
  if (cur.Consume(']')) return out;
  do {
    std::string_view item = cur.CaptureValue();
    double a = GetDoubleOr(item, k1, 0.0);
    double b = GetDoubleOr(item, k2, 0.0);
    out.emplace_back(a, b);
  } while (cur.Consume(','));
  return out;
}

// --- JSON formatting utilities ---

std::string ToUtf8(const pcl::String& s) {
  const pcl::IsoString utf8 = s.ToUTF8();
  return std::string(utf8.c_str(), utf8.Length());
}

std::string ToUtf8(const pcl::IsoString& s) {
  return std::string(s.c_str(), s.Length());
}

std::string ToLowerAscii(std::string_view s) {
  std::string out;
  out.reserve(s.size());
  for (unsigned char c : s) out.push_back(static_cast<char>(std::tolower(c)));
  return out;
}

std::string JsonNumber(double v) {
  if (!std::isfinite(v)) return "null";
  if (v == 0.0) return "0";
  std::ostringstream os;
  os.imbue(std::locale::classic());
  os << std::setprecision(17) << v;
  return os.str();
}

std::string JsonStringList(const pcl::IsoStringList& list) {
  std::ostringstream os;
  os << '[';
  for (pcl::size_type i = 0; i < list.Length(); ++i) {
    if (i > 0) os << ',';
    os << JsonString(ToUtf8(list[i]));
  }
  os << ']';
  return os.str();
}

std::string VariantToJson(const pcl::Variant& v) {
  if (!v.IsValid()) return "null";
  if (v.Type() == pcl::VariantType::Boolean) return v.ToBool() ? "true" : "false";
  if (v.IsString()) return JsonString(ToUtf8(v.ToString()));
  if (v.CanConvertToDouble() && !v.IsString()) {
    const double d = v.ToDouble();
    return JsonNumber(d);
  }
  if (v.CanConvertToString()) return JsonString(ToUtf8(v.ToString()));
  return "null";
}

const char* ParamTypeName(pcl::ProcessParameter::data_type t) {
  using namespace pcl::ProcessParameterType;
  switch (t) {
    case Int8: return "int8";
    case UInt8: return "uint8";
    case Int16: return "int16";
    case UInt16: return "uint16";
    case Int32: return "int32";
    case UInt32: return "uint32";
    case Int64: return "int64";
    case UInt64: return "uint64";
    case Float: return "float";
    case Double: return "double";
    case Boolean: return "boolean";
    case Enumeration: return "enumeration";
    case String: return "string";
    case Block: return "block";
    case Table: return "table";
    default: return "unknown";
  }
}

std::string SerializeParam(const pcl::ProcessParameter& p, bool includeDescriptions) {
  std::ostringstream os;
  os << "{\"id\":" << JsonString(ToUtf8(p.Id()))
     << ",\"aliases\":" << JsonStringList(p.Aliases())
     << ",\"type\":" << JsonString(ParamTypeName(p.Type()))
     << ",\"required\":" << (p.IsRequired() ? "true" : "false")
     << ",\"readOnly\":" << (p.IsReadOnly() ? "true" : "false");

  std::string defaultJson = "null";
  try {
    defaultJson = VariantToJson(p.DefaultValue());
  } catch (...) {
    defaultJson = "null";
  }
  os << ",\"defaultValue\":" << defaultJson;

  if (p.IsNumeric()) {
    try {
      double mn = 0, mx = 0;
      p.GetNumericRange(mn, mx);
      std::ostringstream sub;
      sub << ",\"min\":" << JsonNumber(mn) << ",\"max\":" << JsonNumber(mx);
      if (p.IsReal()) {
        const int prec = p.Precision();
        const bool sci = p.ScientificNotation();
        sub << ",\"precision\":" << prec
            << ",\"scientificNotation\":" << (sci ? "true" : "false");
      }
      os << sub.str();
    } catch (...) {}
  } else if (p.IsEnumeration()) {
    // Some built-in processes (e.g., PixelMath/CurvesTransformation) have unnamed reserved enum slots that cause
    // pcl::ProcessParameter::EnumerationElements() to throw APIFunctionError; handle per-parameter failures gracefully.
    try {
      const auto elems = p.EnumerationElements();
      std::ostringstream sub;
      sub << ",\"elements\":[";
      for (pcl::size_type i = 0; i < elems.Length(); ++i) {
        if (i > 0) sub << ',';
        sub << "{\"id\":" << JsonString(ToUtf8(elems[i].id))
            << ",\"aliases\":" << JsonStringList(elems[i].aliases)
            << ",\"value\":" << elems[i].value << '}';
      }
      sub << ']';
      os << sub.str();
    } catch (...) {}
  } else if (p.IsString() || p.IsBlock()) {
    try {
      pcl::size_type minLen = 0, maxLen = 0;
      p.GetLengthLimits(minLen, maxLen);
      os << ",\"minLength\":" << static_cast<unsigned long long>(minLen)
         << ",\"maxLength\":" << static_cast<unsigned long long>(maxLen);
    } catch (...) {}
  } else if (p.IsTable()) {
    try {
      const auto cols = p.TableColumns();
      std::ostringstream sub;
      sub << ",\"columns\":[";
      for (pcl::size_type i = 0; i < cols.Length(); ++i) {
        if (i > 0) sub << ',';
        sub << SerializeParam(cols[i], includeDescriptions);
      }
      sub << ']';
      os << sub.str();
    } catch (...) {}
  }

  if (includeDescriptions) {
    try {
      const auto desc = ToUtf8(p.Description());
      if (!desc.empty()) os << ",\"description\":" << JsonString(desc);
    } catch (...) {}
    try {
      const auto comment = ToUtf8(p.ScriptComment());
      if (!comment.empty()) os << ",\"scriptComment\":" << JsonString(comment);
    } catch (...) {}
  }
  os << '}';
  return os.str();
}

pcl::View ResolveNativeView(const std::string& viewId) {
  pcl::View v = pcl::View::ViewById(pcl::IsoString(viewId.c_str()));
  if (!v.IsNull()) return v;
  pcl::ImageWindow w = pcl::ImageWindow::WindowById(pcl::IsoString(viewId.c_str()));
  if (!w.IsNull()) return w.MainView();
  throw std::runtime_error("View not found: " + viewId);
}

// Unified normalized [0, 1] pixel sampling compatible with all PCL float and integer image formats.
double SampleNormalized(const pcl::ImageVariant& img, int x, int y, int c) {
  if (img.IsFloatSample()) {
    if (img.BitsPerSample() == 64) {
      const auto& d = static_cast<const pcl::DImage&>(*img);
      return d.Pixel(x, y, c);
    }
    const auto& f = static_cast<const pcl::Image&>(*img);
    return static_cast<double>(f.Pixel(x, y, c));
  }
  if (img.BitsPerSample() == 8) {
    const auto& u = static_cast<const pcl::UInt8Image&>(*img);
    return static_cast<double>(u.Pixel(x, y, c)) / 255.0;
  }
  if (img.BitsPerSample() == 16) {
    const auto& u = static_cast<const pcl::UInt16Image&>(*img);
    return static_cast<double>(u.Pixel(x, y, c)) / 65535.0;
  }
  if (img.BitsPerSample() == 32) {
    const auto& u = static_cast<const pcl::UInt32Image&>(*img);
    return static_cast<double>(u.Pixel(x, y, c)) / 4294967295.0;
  }
  return 0.0;
}

double MedianOf(std::vector<double> vals) {
  if (vals.empty()) return std::numeric_limits<double>::quiet_NaN();
  const std::size_t mid = vals.size() / 2;
  std::nth_element(vals.begin(), vals.begin() + static_cast<std::ptrdiff_t>(mid), vals.end());
  double m = vals[mid];
  if (vals.size() % 2 == 0) {
    const auto lo = *std::max_element(vals.begin(), vals.begin() + static_cast<std::ptrdiff_t>(mid));
    m = 0.5 * (m + lo);
  }
  return m;
}

// --- 5 native PCL operation implementations ---

std::string RunProcessCatalog(std::string_view argsJson) {
  const auto categoryFilter = GetOptString(argsJson, "category");
  const auto queryFilter = GetOptString(argsJson, "query");
  const bool includeDesc = GetBoolOr(argsJson, "includeDescriptions", false);
  const std::string qLow = queryFilter ? ToLowerAscii(*queryFilter) : std::string();

  const auto categories = pcl::Process::AllProcessCategories();
  const auto procs = categoryFilter && !categoryFilter->empty()
    ? pcl::Process::ProcessesByCategory(pcl::IsoString(categoryFilter->c_str()))
    : pcl::Process::AllProcesses();

  std::ostringstream items;
  items << '[';
  std::size_t count = 0;
  for (pcl::size_type i = 0; i < procs.Length(); ++i) {
    const auto& p = procs[i];
    const std::string id = ToUtf8(p.Id());
    if (id.empty()) continue;
    const std::string desc = includeDesc || !qLow.empty() ? ToUtf8(p.Description()) : std::string();
    if (!qLow.empty()) {
      bool matched = ToLowerAscii(id).find(qLow) != std::string::npos ||
                     ToLowerAscii(desc).find(qLow) != std::string::npos;
      if (!matched) {
        const auto aliases = p.Aliases();
        for (pcl::size_type a = 0; a < aliases.Length(); ++a) {
          if (ToLowerAscii(ToUtf8(aliases[a])).find(qLow) != std::string::npos) {
            matched = true;
            break;
          }
        }
      }
      if (!matched) continue;
    }
    if (count > 0) items << ',';
    items << "{\"id\":" << JsonString(id)
          << ",\"categories\":" << JsonStringList(p.Categories())
          << ",\"aliases\":" << JsonStringList(p.Aliases())
          << ",\"version\":" << p.Version()
          << ",\"canProcessViews\":" << (p.CanProcessViews() ? "true" : "false")
          << ",\"canProcessGlobal\":" << (p.CanProcessGlobal() ? "true" : "false")
          << ",\"canProcessImages\":" << (p.CanProcessImages() ? "true" : "false")
          << ",\"prefersGlobal\":" << (p.PrefersGlobalExecution() ? "true" : "false");
    if (includeDesc && !desc.empty()) items << ",\"description\":" << JsonString(desc);
    items << '}';
    ++count;
  }
  items << ']';

  std::ostringstream out;
  out << "{\"categories\":" << JsonStringList(categories)
      << ",\"totalInScope\":" << static_cast<unsigned long long>(procs.Length())
      << ",\"count\":" << count
      << ",\"processes\":" << items.str() << '}';
  return out.str();
}

std::string RunProcessMetadata(std::string_view argsJson) {
  const auto processId = GetOptString(argsJson, "processId");
  if (!processId || processId->empty()) throw std::runtime_error("processId is required");
  const bool includeDesc = GetBoolOr(argsJson, "includeDescriptions", true);

  pcl::Process proc(pcl::IsoString(processId->c_str()));
  if (proc.Id().IsEmpty()) throw std::runtime_error("Process not installed: " + *processId);

  const auto params = proc.Parameters();
  std::ostringstream out;
  out << "{\"processId\":" << JsonString(ToUtf8(proc.Id()))
      << ",\"categories\":" << JsonStringList(proc.Categories())
      << ",\"aliases\":" << JsonStringList(proc.Aliases())
      << ",\"version\":" << proc.Version()
      << ",\"canProcessViews\":" << (proc.CanProcessViews() ? "true" : "false")
      << ",\"canProcessGlobal\":" << (proc.CanProcessGlobal() ? "true" : "false")
      << ",\"canProcessImages\":" << (proc.CanProcessImages() ? "true" : "false")
      << ",\"prefersGlobal\":" << (proc.PrefersGlobalExecution() ? "true" : "false");
  if (includeDesc) {
    const auto desc = ToUtf8(proc.Description());
    const auto sc = ToUtf8(proc.ScriptComment());
    if (!desc.empty()) out << ",\"description\":" << JsonString(desc);
    if (!sc.empty()) out << ",\"scriptComment\":" << JsonString(sc);
  }
  out << ",\"parameters\":[";
  for (pcl::size_type i = 0; i < params.Length(); ++i) {
    if (i > 0) out << ',';
    out << SerializeParam(params[i], includeDesc);
  }
  out << "]}";
  return out.str();
}

// Great-circle angular distance on the celestial sphere (degrees).
double AngularDistanceDeg(const pcl::DPoint& a, const pcl::DPoint& b) {
  constexpr double kRad = 3.14159265358979323846 / 180.0;
  const double ra1 = a.x * kRad, dec1 = a.y * kRad;
  const double ra2 = b.x * kRad, dec2 = b.y * kRad;
  const double s1 = std::sin(0.5 * (dec2 - dec1));
  const double s2 = std::sin(0.5 * (ra2 - ra1));
  const double h = std::clamp(s1 * s1 + std::cos(dec1) * std::cos(dec2) * s2 * s2, 0.0, 1.0);
  return 2.0 * std::asin(std::sqrt(h)) / kRad;
}

double ComputeWindowArcsecPerPx(const pcl::ImageWindow& win, int W, int H) {
  if (win.IsNull() || !win.HasAstrometricSolution()) return 0.0;
  const double cx = 0.5 * W, cy = 0.5 * H;
  pcl::DPoint c0(0, 0), cx1(0, 0), cy1(0, 0);
  if (!win.ImageToCelestial(c0, pcl::DPoint(cx, cy)) ||
      !win.ImageToCelestial(cx1, pcl::DPoint(cx + 1.0, cy)) ||
      !win.ImageToCelestial(cy1, pcl::DPoint(cx, cy + 1.0))) {
    return 0.0;
  }
  const double dx = AngularDistanceDeg(c0, cx1);
  const double dy = AngularDistanceDeg(c0, cy1);
  return 0.5 * (dx + dy) * 3600.0;
}

std::string RunImagePsf(std::string_view argsJson) {
  const auto viewId = GetOptString(argsJson, "viewId");
  if (!viewId) throw std::runtime_error("viewId is required");
  const std::string psfTypeStr = GetOptString(argsJson, "psfType").value_or("moffat4");
  const int maxStars = GetIntOr(argsJson, "maxStars", 400);
  const float sensitivity = static_cast<float>(GetDoubleOr(argsJson, "sensitivity", 0.5));
  const int radialCount = GetIntOr(argsJson, "radialProfiles", 5);

  pcl::View view = ResolveNativeView(*viewId);
  pcl::ImageWindow win = view.Window();
  pcl::ImageVariant img = view.Image();
  if (!img || img.IsComplexSample()) throw std::runtime_error("Unsupported complex or empty image");

  const int W = img.Width();
  const int H = img.Height();
  const int nCh = std::min(img.NumberOfNominalChannels(), 3);

  // Optional WCS plate scale (arcsec/pixel), computed directly via the ImageWindow host API with no extra static library dependencies.
  const double arcsecPerPx = ComputeWindowArcsecPerPx(win, W, H);

  pcl::PSFEstimator estimator;
  if (psfTypeStr == "gaussian") estimator.SetPSFType(pcl::PSFunction::Gaussian);
  else if (psfTypeStr == "moffat") estimator.SetPSFType(pcl::PSFunction::Moffat);
  else if (psfTypeStr == "moffat25") estimator.SetPSFType(pcl::PSFunction::Moffat25);
  else estimator.SetPSFType(pcl::PSFunction::Moffat4);
  estimator.SetMaxStars(maxStars);
  estimator.Detector().SetSensitivity(sensitivity);

  const auto fitted = estimator.FitStars(img);

  struct ZoneAcc {
    std::vector<double> fwhm, fwhmX, fwhmY, ecc, aspect, theta, beta, peak, mad;
  };
  ZoneAcc all, center, tl, tr, bl, br;
  std::vector<const pcl::PSFData*> validStars;
  validStars.reserve(fitted.Length());

  for (pcl::size_type i = 0; i < fitted.Length(); ++i) {
    const auto& s = fitted[i];
    if (!s) continue;
    const double fx = s.FWHMx();
    const double fy = s.FWHMy();
    if (!(fx > 0 && fy > 0 && std::isfinite(fx) && std::isfinite(fy))) continue;
    const double fwhm = std::sqrt(fx * fy);
    const double ratio = std::min(fx, fy) / std::max(fx, fy);
    const double ecc = std::sqrt(std::max(0.0, 1.0 - ratio * ratio));

    auto pushTo = [&](ZoneAcc& z) {
      z.fwhm.push_back(fwhm);
      z.fwhmX.push_back(fx);
      z.fwhmY.push_back(fy);
      z.ecc.push_back(ecc);
      z.aspect.push_back(ratio);
      z.theta.push_back(s.theta);
      z.beta.push_back(s.beta);
      z.peak.push_back(s.A + s.B);
      z.mad.push_back(s.mad);
    };
    pushTo(all);
    validStars.push_back(&s);

    const double nx = s.c0.x / std::max(1, W);
    const double ny = s.c0.y / std::max(1, H);
    if (nx >= 0.3 && nx <= 0.7 && ny >= 0.3 && ny <= 0.7) pushTo(center);
    else if (nx < 0.35 && ny < 0.35) pushTo(tl);
    else if (nx > 0.65 && ny < 0.35) pushTo(tr);
    else if (nx < 0.35 && ny > 0.65) pushTo(bl);
    else if (nx > 0.65 && ny > 0.65) pushTo(br);
  }

  auto serializeZone = [&](const ZoneAcc& z) {
    std::ostringstream os;
    const double mf = MedianOf(z.fwhm);
    os << "{\"count\":" << z.fwhm.size()
       << ",\"fwhmPx\":" << JsonNumber(mf)
       << ",\"fwhmXPx\":" << JsonNumber(MedianOf(z.fwhmX))
       << ",\"fwhmYPx\":" << JsonNumber(MedianOf(z.fwhmY))
       << ",\"fwhmArcsec\":" << (arcsecPerPx > 0 && std::isfinite(mf) ? JsonNumber(mf * arcsecPerPx) : "null")
       << ",\"eccentricity\":" << JsonNumber(MedianOf(z.ecc))
       << ",\"aspectRatio\":" << JsonNumber(MedianOf(z.aspect))
       << ",\"thetaDeg\":" << JsonNumber(MedianOf(z.theta))
       << ",\"beta\":" << JsonNumber(MedianOf(z.beta))
       << ",\"peakMedian\":" << JsonNumber(MedianOf(z.peak))
       << ",\"fitMadMedian\":" << JsonNumber(MedianOf(z.mad)) << '}';
    return os.str();
  };

  // Sort by flux and compute concentric-ring radial PSF profiles for the brightest radialCount stars (detects saturated/flat-topped/fried-egg cores and clipping artifacts).
  std::sort(validStars.begin(), validStars.end(), [](const pcl::PSFData* a, const pcl::PSFData* b) {
    return a->flux > b->flux;
  });

  std::ostringstream topJson;
  topJson << '[';
  const std::size_t nProfiles = std::min<std::size_t>(validStars.size(), static_cast<std::size_t>(std::max(0, radialCount)));
  for (std::size_t i = 0; i < nProfiles; ++i) {
    const auto* s = validStars[i];
    const double cx = s->c0.x;
    const double cy = s->c0.y;
    const int maxR = 14;
    std::vector<double> sumL(static_cast<std::size_t>(maxR + 1), 0.0);
    std::vector<double> sumR(static_cast<std::size_t>(maxR + 1), 0.0);
    std::vector<double> sumG(static_cast<std::size_t>(maxR + 1), 0.0);
    std::vector<double> sumB(static_cast<std::size_t>(maxR + 1), 0.0);
    std::vector<int> cntL(static_cast<std::size_t>(maxR + 1), 0);
    const int x0 = std::max(0, static_cast<int>(std::floor(cx)) - maxR);
    const int x1 = std::min(W - 1, static_cast<int>(std::ceil(cx)) + maxR);
    const int y0 = std::max(0, static_cast<int>(std::floor(cy)) - maxR);
    const int y1 = std::min(H - 1, static_cast<int>(std::ceil(cy)) + maxR);
    for (int y = y0; y <= y1; ++y) {
      for (int x = x0; x <= x1; ++x) {
        const double dist = std::hypot(static_cast<double>(x) - cx, static_cast<double>(y) - cy);
        const int r = static_cast<int>(std::lround(dist));
        if (r > maxR) continue;
        const double rv = SampleNormalized(img, x, y, 0);
        const double gv = nCh >= 3 ? SampleNormalized(img, x, y, 1) : rv;
        const double bv = nCh >= 3 ? SampleNormalized(img, x, y, 2) : rv;
        const double lum = nCh >= 3 ? (0.2126 * rv + 0.7152 * gv + 0.0722 * bv) : rv;
        sumL[static_cast<std::size_t>(r)] += lum;
        sumR[static_cast<std::size_t>(r)] += rv;
        sumG[static_cast<std::size_t>(r)] += gv;
        sumB[static_cast<std::size_t>(r)] += bv;
        cntL[static_cast<std::size_t>(r)] += 1;
      }
    }
    auto serializeProfile = [&](const std::vector<double>& sums) {
      std::ostringstream ps;
      ps << '[';
      for (int r = 0; r <= maxR; ++r) {
        if (r > 0) ps << ',';
        const int c = cntL[static_cast<std::size_t>(r)];
        ps << (c > 0 ? JsonNumber(sums[static_cast<std::size_t>(r)] / c) : "null");
      }
      ps << ']';
      return ps.str();
    };
    if (i > 0) topJson << ',';
    topJson << "{\"x\":" << JsonNumber(cx)
            << ",\"y\":" << JsonNumber(cy)
            << ",\"fwhmX\":" << JsonNumber(s->FWHMx())
            << ",\"fwhmY\":" << JsonNumber(s->FWHMy())
            << ",\"peak\":" << JsonNumber(s->A + s->B)
            << ",\"background\":" << JsonNumber(s->B)
            << ",\"flux\":" << JsonNumber(s->flux)
            << ",\"beta\":" << JsonNumber(s->beta)
            << ",\"radialProfile\":" << serializeProfile(sumL);
    if (nCh >= 3) {
      topJson << ",\"radialProfileR\":" << serializeProfile(sumR)
              << ",\"radialProfileG\":" << serializeProfile(sumG)
              << ",\"radialProfileB\":" << serializeProfile(sumB);
    }
    topJson << '}';
  }
  topJson << ']';

  // Run 32-bit float star post-processing artifact audit (clipping, dark ringing, chromatic fringing, azimuthal blotches, Planckian check, hard edges).
  std::vector<StarAuditCandidate> auditCandidates;
  auditCandidates.reserve(validStars.size());
  for (const auto* s : validStars) {
    auditCandidates.push_back({
      s->c0.x,
      s->c0.y,
      std::sqrt(s->FWHMx() * s->FWHMy()),
      s->A + s->B,
      s->flux,
    });
  }
  const auto postAudit = AnalyzeStarArtifacts(
    W, H, nCh, auditCandidates,
    [&](int x, int y, int ch) { return SampleNormalized(img, x, y, ch); },
    120);

  std::ostringstream out;
  out << "{\"viewId\":" << JsonString(ToUtf8(view.FullId()))
      << ",\"width\":" << W << ",\"height\":" << H
      << ",\"psfType\":" << JsonString(psfTypeStr)
      << ",\"resolutionArcsecPerPx\":" << (arcsecPerPx > 0 ? JsonNumber(arcsecPerPx) : "null")
      << ",\"detectedTotal\":" << static_cast<unsigned long long>(fitted.Length())
      << ",\"fittedCount\":" << validStars.size()
      << ",\"summary\":" << serializeZone(all)
      << ",\"zones\":{\"center\":" << serializeZone(center)
      << ",\"tl\":" << serializeZone(tl)
      << ",\"tr\":" << serializeZone(tr)
      << ",\"bl\":" << serializeZone(bl)
      << ",\"br\":" << serializeZone(br) << '}'
      << ",\"brightestStars\":" << topJson.str()
      << ",\"postProcessing\":" << SerializeStarPostAuditJson(postAudit) << '}';
  return out.str();
}

std::string RunImageHistogram(std::string_view argsJson) {
  const auto viewId = GetOptString(argsJson, "viewId");
  if (!viewId) throw std::runtime_error("viewId is required");
  const auto rectOpt = GetOptRect(argsJson, "rect");
  const bool includeLum = GetBoolOr(argsJson, "includeLuminance", true);

  pcl::View view = ResolveNativeView(*viewId);
  pcl::ImageVariant img = view.Image();
  if (!img || img.IsComplexSample()) throw std::runtime_error("Unsupported complex or empty image");

  const int W = img.Width();
  const int H = img.Height();
  const int nCh = std::min(img.NumberOfNominalChannels(), 3);
  int x0 = 0, y0 = 0, x1 = W, y1 = H;
  if (rectOpt) {
    x0 = std::clamp((*rectOpt)[0], 0, std::max(0, W - 1));
    y0 = std::clamp((*rectOpt)[1], 0, std::max(0, H - 1));
    x1 = std::clamp((*rectOpt)[2], x0 + 1, W);
    y1 = std::clamp((*rectOpt)[3], y0 + 1, H);
  }

  constexpr int kBins = 65536;
  struct ChanAcc {
    std::vector<std::uint64_t> hist = std::vector<std::uint64_t>(kBins, 0);
    double minV = std::numeric_limits<double>::infinity();
    double maxV = -std::numeric_limits<double>::infinity();
    double sum = 0.0;
    double sumSq = 0.0;
    std::uint64_t count = 0;
    std::uint64_t zeroClipped = 0;
    std::uint64_t satClipped = 0;

    void Add(double v) {
      if (!std::isfinite(v)) return;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
      sum += v;
      sumSq += v * v;
      ++count;
      if (v <= 1e-7) ++zeroClipped;
      if (v >= 0.9999) ++satClipped;
      const double clamped = std::clamp(v, 0.0, 1.0);
      const int bin = std::clamp(static_cast<int>(clamped * (kBins - 1) + 0.5), 0, kBins - 1);
      ++hist[static_cast<std::size_t>(bin)];
    }

    double Quantile(double q) const {
      if (count == 0) return 0.0;
      const std::uint64_t target = static_cast<std::uint64_t>(std::ceil(q * static_cast<double>(count)));
      std::uint64_t acc = 0;
      for (int i = 0; i < kBins; ++i) {
        acc += hist[static_cast<std::size_t>(i)];
        if (acc >= target) return static_cast<double>(i) / static_cast<double>(kBins - 1);
      }
      return 1.0;
    }

    std::string ToJson() const {
      const double mean = count > 0 ? sum / static_cast<double>(count) : 0.0;
      const double var = count > 0 ? std::max(0.0, sumSq / static_cast<double>(count) - mean * mean) : 0.0;
      std::ostringstream os;
      os << "{\"count\":" << count
         << ",\"min\":" << JsonNumber(count > 0 ? minV : 0.0)
         << ",\"max\":" << JsonNumber(count > 0 ? maxV : 0.0)
         << ",\"mean\":" << JsonNumber(mean)
         << ",\"stdDev\":" << JsonNumber(std::sqrt(var))
         << ",\"p001\":" << JsonNumber(Quantile(0.001))
         << ",\"p01\":" << JsonNumber(Quantile(0.01))
         << ",\"p05\":" << JsonNumber(Quantile(0.05))
         << ",\"p25\":" << JsonNumber(Quantile(0.25))
         << ",\"p50\":" << JsonNumber(Quantile(0.50))
         << ",\"p75\":" << JsonNumber(Quantile(0.75))
         << ",\"p95\":" << JsonNumber(Quantile(0.95))
         << ",\"p99\":" << JsonNumber(Quantile(0.99))
         << ",\"p999\":" << JsonNumber(Quantile(0.999))
         << ",\"zeroClippedFrac\":" << JsonNumber(count > 0 ? static_cast<double>(zeroClipped) / static_cast<double>(count) : 0.0)
         << ",\"satClippedFrac\":" << JsonNumber(count > 0 ? static_cast<double>(satClipped) / static_cast<double>(count) : 0.0)
         << '}';
      return os.str();
    }
  };

  std::vector<ChanAcc> chans(static_cast<std::size_t>(nCh));
  ChanAcc lumAcc;
  const bool computeLum = includeLum && nCh == 3;

  for (int y = y0; y < y1; ++y) {
    for (int x = x0; x < x1; ++x) {
      if (computeLum) {
        const double r = SampleNormalized(img, x, y, 0);
        const double g = SampleNormalized(img, x, y, 1);
        const double b = SampleNormalized(img, x, y, 2);
        chans[0].Add(r);
        chans[1].Add(g);
        chans[2].Add(b);
        lumAcc.Add(0.2126 * r + 0.7152 * g + 0.0722 * b);
      } else {
        for (int c = 0; c < nCh; ++c) {
          chans[static_cast<std::size_t>(c)].Add(SampleNormalized(img, x, y, c));
        }
      }
    }
  }

  std::ostringstream out;
  out << "{\"viewId\":" << JsonString(ToUtf8(view.FullId()))
      << ",\"width\":" << W << ",\"height\":" << H << ",\"channels\":" << nCh
      << ",\"rect\":[" << x0 << ',' << y0 << ',' << x1 << ',' << y1 << ']'
      << ",\"perChannel\":[";
  for (int c = 0; c < nCh; ++c) {
    if (c > 0) out << ',';
    out << chans[static_cast<std::size_t>(c)].ToJson();
  }
  out << ']';
  if (computeLum) out << ",\"luminance\":" << lumAcc.ToJson();
  out << '}';
  return out.str();
}

std::string RunImageWcs(std::string_view argsJson) {
  const auto viewId = GetOptString(argsJson, "viewId");
  if (!viewId) throw std::runtime_error("viewId is required");
  const auto pxPts = GetPointPairs(argsJson, "pixelPoints", "x", "y");
  const auto celPts = GetPointPairs(argsJson, "celestialPoints", "ra", "dec");

  pcl::View view = ResolveNativeView(*viewId);
  pcl::ImageWindow win = view.Window();
  if (win.IsNull()) throw std::runtime_error("Window not found for view: " + *viewId);

  if (!win.HasAstrometricSolution()) {
    std::ostringstream out;
    out << "{\"viewId\":" << JsonString(ToUtf8(view.FullId()))
        << ",\"hasSolution\":false}";
    return out.str();
  }

  const pcl::ImageVariant img = view.Image();
  const int W = img.Width();
  const int H = img.Height();
  const double cx = 0.5 * W, cy = 0.5 * H;

  pcl::DPoint centerRD(0, 0), pxRight(0, 0), pxUp(0, 0);
  const bool hasCenter = win.ImageToCelestial(centerRD, pcl::DPoint(cx, cy));
  const double arcsecPerPx = ComputeWindowArcsecPerPx(win, W, H);
  const double resDeg = arcsecPerPx / 3600.0;

  // Derive position angle and mirror flip from small local tangent-plane displacements at the image center.
  double rotDeg = 0.0;
  bool flipped = false;
  if (hasCenter && win.ImageToCelestial(pxRight, pcl::DPoint(cx + 10.0, cy)) &&
      win.ImageToCelestial(pxUp, pcl::DPoint(cx, cy - 10.0))) {
    constexpr double kRad = 3.14159265358979323846 / 180.0;
    const double cosDec = std::cos(centerRD.y * kRad);
    auto wrapDra = [](double d) {
      while (d > 180.0) d -= 360.0;
      while (d < -180.0) d += 360.0;
      return d;
    };
    const double ux = wrapDra(pxRight.x - centerRD.x) * cosDec;
    const double uy = pxRight.y - centerRD.y;
    const double vx = wrapDra(pxUp.x - centerRD.x) * cosDec;
    const double vy = pxUp.y - centerRD.y;
    // Celestial position angle (east of north) corresponding to image up (-y).
    rotDeg = std::atan2(vx, vy) / kRad;
    if (rotDeg < 0.0) rotDeg += 360.0;
    // For standard north-up, east-left orientation, u points west (-RA) and v points north (+Dec), so det = ux*vy - uy*vx < 0.
    flipped = (ux * vy - uy * vx) > 0.0;
  }

  std::string refSys = "ICRS";
  try {
    const auto vProp = win.MainView().PropertyValue("Observation:CelestialReferenceSystem");
    if (vProp.IsValid() && vProp.IsString()) {
      const auto s = ToUtf8(vProp.ToString());
      if (!s.empty()) refSys = s;
    }
  } catch (...) {}

  double searchRadiusDeg = 0.0;
  auto cornerJson = [&](double x, double y) {
    pcl::DPoint rd(0, 0);
    if (!win.ImageToCelestial(rd, pcl::DPoint(x, y))) return std::string("null");
    if (hasCenter) searchRadiusDeg = std::max(searchRadiusDeg, AngularDistanceDeg(centerRD, rd));
    return "{\"ra\":" + JsonNumber(rd.x) + ",\"dec\":" + JsonNumber(rd.y) + "}";
  };
  const std::string cTL = cornerJson(0, 0);
  const std::string cTR = cornerJson(W, 0);
  const std::string cBL = cornerJson(0, H);
  const std::string cBR = cornerJson(W, H);

  std::ostringstream p2c;
  p2c << '[';
  for (std::size_t i = 0; i < pxPts.size(); ++i) {
    if (i > 0) p2c << ',';
    pcl::DPoint rd(0, 0);
    const bool ok = win.ImageToCelestial(rd, pcl::DPoint(pxPts[i].first, pxPts[i].second));
    p2c << "{\"x\":" << JsonNumber(pxPts[i].first) << ",\"y\":" << JsonNumber(pxPts[i].second)
        << ",\"ok\":" << (ok ? "true" : "false")
        << ",\"ra\":" << (ok ? JsonNumber(rd.x) : "null")
        << ",\"dec\":" << (ok ? JsonNumber(rd.y) : "null") << '}';
  }
  p2c << ']';

  std::ostringstream c2p;
  c2p << '[';
  for (std::size_t i = 0; i < celPts.size(); ++i) {
    if (i > 0) c2p << ',';
    pcl::DPoint px(0, 0);
    const bool ok = win.CelestialToImage(px, pcl::DPoint(celPts[i].first, celPts[i].second));
    const bool inBounds = ok && px.x >= 0 && px.x <= W && px.y >= 0 && px.y <= H;
    c2p << "{\"ra\":" << JsonNumber(celPts[i].first) << ",\"dec\":" << JsonNumber(celPts[i].second)
        << ",\"ok\":" << (ok ? "true" : "false")
        << ",\"inBounds\":" << (inBounds ? "true" : "false")
        << ",\"x\":" << (ok ? JsonNumber(px.x) : "null")
        << ",\"y\":" << (ok ? JsonNumber(px.y) : "null") << '}';
  }
  c2p << ']';

  std::ostringstream out;
  out << "{\"viewId\":" << JsonString(ToUtf8(view.FullId()))
      << ",\"hasSolution\":true"
      << ",\"width\":" << W << ",\"height\":" << H
      << ",\"referenceSystem\":" << JsonString(refSys)
      << ",\"resolutionArcsecPerPx\":" << JsonNumber(arcsecPerPx)
      << ",\"fovDeg\":{\"width\":" << JsonNumber(resDeg * W) << ",\"height\":" << JsonNumber(resDeg * H) << '}'
      << ",\"rotationDeg\":" << JsonNumber(rotDeg)
      << ",\"flipped\":" << (flipped ? "true" : "false")
      << ",\"searchRadiusDeg\":" << JsonNumber(searchRadiusDeg)
      << ",\"center\":" << (hasCenter ? ("{\"ra\":" + JsonNumber(centerRD.x) + ",\"dec\":" + JsonNumber(centerRD.y) + "}") : "null")
      << ",\"corners\":{\"tl\":" << cTL
      << ",\"tr\":" << cTR
      << ",\"bl\":" << cBL
      << ",\"br\":" << cBR << '}'
      << ",\"pixelToCelestial\":" << p2c.str()
      << ",\"celestialToPixel\":" << c2p.str() << '}';
  return out.str();
}

// --- Native C++20 zero-window JPEG renderer (native.image.render) ---

double EvalMtf(double m, double x) {
  if (x <= 0.0) return 0.0;
  if (x >= 1.0) return 1.0;
  if (m == 0.5) return x;
  const double denom = (2.0 * m - 1.0) * x - m;
  if (std::abs(denom) <= 1e-12) return x;
  return std::clamp(((m - 1.0) * x) / denom, 0.0, 1.0);
}

using StfRow = std::array<double, 5>; // [m, c0, c1, r0, r1]
using StfMatrix = std::array<StfRow, 4>;

bool IsIdentityRow(const StfRow& r) {
  return r[0] == 0.5 && r[1] == 0.0 && r[2] == 1.0 && r[3] == 0.0 && r[4] == 1.0;
}

double ApplyStfRow(double x, const StfRow& r) {
  double t = x;
  const double clipRange = r[2] - r[1];
  if (r[1] != 0.0 || r[2] != 1.0) {
    if (clipRange > 1e-12) t = std::clamp((t - r[1]) / clipRange, 0.0, 1.0);
    else t = (t >= r[2]) ? 1.0 : 0.0;
  } else {
    t = std::clamp(t, 0.0, 1.0);
  }
  if (r[0] != 0.5) t = EvalMtf(r[0], t);
  const double expRange = r[4] - r[3];
  if ((r[3] != 0.0 || r[4] != 1.0) && expRange > 1e-12) {
    t = std::clamp((t - r[3]) / expRange, 0.0, 1.0);
  }
  return std::clamp(t, 0.0, 1.0);
}

std::optional<StfMatrix> ParseDisplayFunction(std::string_view argsJson) {
  const auto raw = FindField(argsJson, "displayFunction");
  if (!raw || raw->empty() || (*raw)[0] != '[') return std::nullopt;
  JsonCursor cur(*raw);
  if (!cur.Consume('[')) return std::nullopt;
  StfMatrix mat{};
  for (std::size_t r = 0; r < 4; ++r) {
    if (r > 0 && !cur.Consume(',')) throw std::runtime_error("displayFunction must have 4 rows");
    if (!cur.Consume('[')) throw std::runtime_error("displayFunction row must be an array");
    for (std::size_t c = 0; c < 5; ++c) {
      if (c > 0 && !cur.Consume(',')) throw std::runtime_error("displayFunction row must have 5 numbers");
      mat[r][c] = cur.ReadNumber();
    }
    if (!cur.Consume(']')) throw std::runtime_error("unterminated displayFunction row");
  }
  cur.Consume(']');
  return mat;
}

std::pair<double, double> FastChannelMedianMad(const pcl::ImageVariant& img, int c) {
  constexpr int kBins = 65536;
  const int W = img.Width(), H = img.Height();
  const std::uint64_t total = static_cast<std::uint64_t>(W) * static_cast<std::uint64_t>(H);
  if (total == 0) return {0.0, 0.0};
  std::vector<std::uint64_t> hist(kBins, 0);
  for (int y = 0; y < H; ++y) {
    for (int x = 0; x < W; ++x) {
      const double v = std::clamp(SampleNormalized(img, x, y, c), 0.0, 1.0);
      const int b = std::clamp(static_cast<int>(v * (kBins - 1) + 0.5), 0, kBins - 1);
      ++hist[static_cast<std::size_t>(b)];
    }
  }
  const std::uint64_t half = total / 2;
  std::uint64_t acc = 0;
  int medBin = 0;
  for (int i = 0; i < kBins; ++i) {
    acc += hist[static_cast<std::size_t>(i)];
    if (acc > half) { medBin = i; break; }
  }
  const double med = static_cast<double>(medBin) / static_cast<double>(kBins - 1);

  // Exact MAD from the same 65536-bin histogram in O(kBins) without re-scanning pixels!
  std::vector<std::uint64_t> devHist(kBins, 0);
  for (int i = 0; i < kBins; ++i) {
    const std::uint64_t cnt = hist[static_cast<std::size_t>(i)];
    if (cnt == 0) continue;
    const int d = std::abs(i - medBin);
    devHist[static_cast<std::size_t>(d)] += cnt;
  }
  acc = 0;
  int madBin = 0;
  for (int i = 0; i < kBins; ++i) {
    acc += devHist[static_cast<std::size_t>(i)];
    if (acc > half) { madBin = i; break; }
  }
  const double mad = static_cast<double>(madBin) / static_cast<double>(kBins - 1);
  return {med, mad};
}

std::string RunImageRender(std::string_view argsJson) {
  const auto viewIdOpt = GetOptString(argsJson, "viewId");
  const auto outputPathOpt = GetOptString(argsJson, "outputPath");
  if (!viewIdOpt || viewIdOpt->empty()) throw std::runtime_error("viewId is required");
  if (!outputPathOpt || outputPathOpt->empty()) throw std::runtime_error("outputPath is required");

  const std::string stfMode = GetOptString(argsJson, "stf").value_or("auto");
  const int quality = std::clamp(GetIntOr(argsJson, "quality", 95), 10, 100);
  const int downsample = std::clamp(GetIntOr(argsJson, "downsample", 1), 1, 16);
  const int maxEdge = GetIntOr(argsJson, "maxEdge", 0);
  const auto rectOpt = GetOptRect(argsJson, "rect");
  const auto explicitDf = ParseDisplayFunction(argsJson);

  pcl::View view = ResolveNativeView(*viewIdOpt);
  const pcl::ImageVariant img = view.Image();
  const int W = img.Width(), H = img.Height();
  if (W <= 0 || H <= 0) throw std::runtime_error("View image has empty dimensions");
  const bool isColor = img.IsColor();
  const int nch = isColor ? std::min(img.NumberOfNominalChannels(), 3) : 1;

  int x0 = 0, y0 = 0, x1 = W, y1 = H;
  if (rectOpt) {
    x0 = std::clamp((*rectOpt)[0], 0, W - 1);
    y0 = std::clamp((*rectOpt)[1], 0, H - 1);
    x1 = std::clamp((*rectOpt)[2], x0 + 1, W);
    y1 = std::clamp((*rectOpt)[3], y0 + 1, H);
  }
  const int cropW = x1 - x0;
  const int cropH = y1 - y0;

  // Compute STF curves (matching PixInsight AutoSTF / GUI STF / explicit displayFunction).
  StfMatrix curves{{
    {0.5, 0.0, 1.0, 0.0, 1.0},
    {0.5, 0.0, 1.0, 0.0, 1.0},
    {0.5, 0.0, 1.0, 0.0, 1.0},
    {0.5, 0.0, 1.0, 0.0, 1.0},
  }};
  std::vector<std::string> warnings;
  std::string effectiveMode = stfMode;
  std::string stfAppliedJson = "null";

  if (explicitDf) {
    curves = *explicitDf;
    effectiveMode = "explicit";
    std::ostringstream dfOut;
    dfOut << '[';
    for (std::size_t r = 0; r < 4; ++r) {
      if (r > 0) dfOut << ',';
      dfOut << '[' << JsonNumber(curves[r][0]) << ',' << JsonNumber(curves[r][1]) << ','
            << JsonNumber(curves[r][2]) << ',' << JsonNumber(curves[r][3]) << ','
            << JsonNumber(curves[r][4]) << ']';
    }
    dfOut << ']';
    stfAppliedJson = dfOut.str();
  } else if (stfMode == "auto" || stfMode == "auto_unlinked") {
    constexpr double kShadowSigma = -2.8;
    constexpr double kTargetBg = 0.25;
    std::vector<double> c0s(static_cast<std::size_t>(nch), 0.0);
    std::vector<double> ms(static_cast<std::size_t>(nch), 0.25);
    bool degenerate = false;
    for (int c = 0; c < nch; ++c) {
      const auto [med, mad] = FastChannelMedianMad(img, c);
      const double sigma = 1.4826 * mad;
      if (med <= 2.0 * sigma) {
        degenerate = true;
        c0s[static_cast<std::size_t>(c)] = 0.0;
        ms[static_cast<std::size_t>(c)] = 0.25;
        warnings.push_back("degenerate-median (med " + JsonNumber(med) + " <= 2x1.4826xMAD " +
                           JsonNumber(sigma) + ", mostly-empty layer): autostretch clamped to gentle fixed MTF");
      } else {
        const double c0 = std::clamp(med + kShadowSigma * sigma, 0.0, 1.0);
        const double normMed = (med - c0) / std::max(1e-12, 1.0 - c0);
        c0s[static_cast<std::size_t>(c)] = c0;
        ms[static_cast<std::size_t>(c)] = EvalMtf(kTargetBg, normMed);
      }
    }
    if (stfMode == "auto" && !degenerate && nch > 1) {
      double avgC0 = 0.0, avgM = 0.0;
      for (int c = 0; c < nch; ++c) {
        avgC0 += c0s[static_cast<std::size_t>(c)];
        avgM += ms[static_cast<std::size_t>(c)];
      }
      avgC0 /= nch;
      avgM /= nch;
      for (int c = 0; c < nch; ++c) { c0s[static_cast<std::size_t>(c)] = avgC0; ms[static_cast<std::size_t>(c)] = avgM; }
    }
    for (int c = 0; c < 3; ++c) {
      const std::size_t idx = static_cast<std::size_t>(c < nch ? c : 0);
      curves[static_cast<std::size_t>(c)] = {ms[idx], c0s[idx], 1.0, 0.0, 1.0};
    }
    std::ostringstream sa;
    sa << '[';
    for (int c = 0; c < nch; ++c) {
      if (c > 0) sa << ',';
      sa << "{\"c0\":" << JsonNumber(c0s[static_cast<std::size_t>(c)])
         << ",\"m\":" << JsonNumber(ms[static_cast<std::size_t>(c)]) << ",\"c1\":1}";
    }
    sa << ']';
    stfAppliedJson = sa.str();
  } else if (stfMode == "view") {
    pcl::View::stf_list stfList;
    if (view.AreScreenTransferFunctionsEnabled()) {
      view.GetScreenTransferFunctions(stfList);
    }
    bool anyActive = false;
    for (pcl::size_type i = 0; i < stfList.Length() && i < 4; ++i) {
      const auto& h = stfList[i];
      curves[static_cast<std::size_t>(i)] = {
        h.MidtonesBalance(), h.ShadowsClipping(), h.HighlightsClipping(), h.LowRange(), h.HighRange()
      };
      if (!IsIdentityRow(curves[static_cast<std::size_t>(i)])) anyActive = true;
    }
    if (!anyActive) {
      warnings.push_back("view has no STF set - rendering as-is");
    }
    std::ostringstream dfOut;
    dfOut << '[';
    for (std::size_t r = 0; r < 4; ++r) {
      if (r > 0) dfOut << ',';
      dfOut << '[' << JsonNumber(curves[r][0]) << ',' << JsonNumber(curves[r][1]) << ','
            << JsonNumber(curves[r][2]) << ',' << JsonNumber(curves[r][3]) << ','
            << JsonNumber(curves[r][4]) << ']';
    }
    dfOut << ']';
    stfAppliedJson = dfOut.str();
  }

  // Output dimensions from downsample and maxEdge (exact same rules as render.ts).
  int outW = cropW, outH = cropH;
  if (downsample > 1) {
    outW = std::max(1, static_cast<int>(std::lround(static_cast<double>(outW) / downsample)));
    outH = std::max(1, static_cast<int>(std::lround(static_cast<double>(outH) / downsample)));
  }
  if (maxEdge > 0) {
    const int longest = std::max(outW, outH);
    if (longest > maxEdge) {
      const double scale = static_cast<double>(maxEdge) / static_cast<double>(longest);
      outW = std::max(1, static_cast<int>(std::lround(outW * scale)));
      outH = std::max(1, static_cast<int>(std::lround(outH * scale)));
    }
  }

  const bool applyLightness = !IsIdentityRow(curves[3]);
  const bool sameDimensions = (outW == cropW && outH == cropH);
  pcl::Bitmap bmp(outW, outH, pcl::BitmapFormat::RGB32);

  for (int oy = 0; oy < outH; ++oy) {
    pcl::RGBA* dstRow = bmp.ScanLine(oy);
    const int sy0 = sameDimensions ? (y0 + oy) : std::clamp(y0 + static_cast<int>(std::floor(static_cast<double>(oy) * cropH / outH)), y0, y1 - 1);
    const int sy1 = sameDimensions ? (sy0 + 1) : std::clamp(y0 + static_cast<int>(std::ceil(static_cast<double>(oy + 1) * cropH / outH)), sy0 + 1, y1);

    for (int ox = 0; ox < outW; ++ox) {
      const int sx0 = sameDimensions ? (x0 + ox) : std::clamp(x0 + static_cast<int>(std::floor(static_cast<double>(ox) * cropW / outW)), x0, x1 - 1);
      const int sx1 = sameDimensions ? (sx0 + 1) : std::clamp(x0 + static_cast<int>(std::ceil(static_cast<double>(ox + 1) * cropW / outW)), sx0 + 1, x1);

      const double invCount = 1.0 / static_cast<double>((sx1 - sx0) * (sy1 - sy0));
      double rVal = 0.0, gVal = 0.0, bVal = 0.0;
      if (isColor) {
        for (int sy = sy0; sy < sy1; ++sy) {
          for (int sx = sx0; sx < sx1; ++sx) {
            rVal += SampleNormalized(img, sx, sy, 0);
            gVal += SampleNormalized(img, sx, sy, 1);
            bVal += SampleNormalized(img, sx, sy, 2);
          }
        }
        rVal = ApplyStfRow(rVal * invCount, curves[0]);
        gVal = ApplyStfRow(gVal * invCount, curves[1]);
        bVal = ApplyStfRow(bVal * invCount, curves[2]);
        if (applyLightness) {
          rVal = ApplyStfRow(rVal, curves[3]);
          gVal = ApplyStfRow(gVal, curves[3]);
          bVal = ApplyStfRow(bVal, curves[3]);
        }
      } else {
        for (int sy = sy0; sy < sy1; ++sy) {
          for (int sx = sx0; sx < sx1; ++sx) {
            rVal += SampleNormalized(img, sx, sy, 0);
          }
        }
        rVal = ApplyStfRow(rVal * invCount, curves[0]);
        if (applyLightness) rVal = ApplyStfRow(rVal, curves[3]);
        gVal = rVal;
        bVal = rVal;
      }

      const int r8 = std::clamp(static_cast<int>(rVal * 255.0 + 0.5), 0, 255);
      const int g8 = std::clamp(static_cast<int>(gVal * 255.0 + 0.5), 0, 255);
      const int b8 = std::clamp(static_cast<int>(bVal * 255.0 + 0.5), 0, 255);
      dstRow[ox] = pcl::RGBAColor(r8, g8, b8);
    }
  }

  bmp.Save(pcl::IsoString(outputPathOpt->c_str()).UTF8ToUTF16(), quality);

  std::ostringstream out;
  out << "{\"viewId\":" << JsonString(*viewIdOpt)
      << ",\"path\":" << JsonString(*outputPathOpt)
      << ",\"sourceWidth\":" << W
      << ",\"sourceHeight\":" << H
      << ",\"cropRect\":[" << x0 << ',' << y0 << ',' << x1 << ',' << y1 << ']'
      << ",\"width\":" << outW
      << ",\"height\":" << outH
      << ",\"color\":" << (isColor ? "true" : "false")
      << ",\"stfMode\":" << JsonString(effectiveMode)
      << ",\"stfApplied\":" << stfAppliedJson
      << ",\"warnings\":[";
  for (std::size_t i = 0; i < warnings.size(); ++i) {
    if (i > 0) out << ',';
    out << JsonString(warnings[i]);
  }
  out << "]}";
  return out.str();
}

// --- Native C++20 background gradient grid & plane fit (native.image.gradient) ---

std::string RunImageGradient(std::string_view argsJson) {
  const auto viewIdOpt = GetOptString(argsJson, "viewId");
  if (!viewIdOpt || viewIdOpt->empty()) throw std::runtime_error("viewId is required");
  const int g = std::clamp(GetIntOr(argsJson, "gridSize", 5), 2, 9);
  const double boxFraction = std::clamp(GetDoubleOr(argsJson, "boxFraction", 0.04), 0.01, 0.2);

  pcl::View view = ResolveNativeView(*viewIdOpt);
  const pcl::ImageVariant img = view.Image();
  const int W = img.Width(), H = img.Height();
  const int bw = std::min(W, std::max(16, static_cast<int>(std::lround(W * boxFraction))));
  const int bh = std::min(H, std::max(16, static_cast<int>(std::lround(H * boxFraction))));
  const bool isColor = img.IsColor();
  const int nch = isColor ? std::min(img.NumberOfNominalChannels(), 3) : 1;
  static constexpr const char* kChNames[3] = {"R", "G", "B"};

  auto boxMedian = [&](int bx0, int by0, int c) -> double {
    std::vector<double> samples;
    samples.reserve(static_cast<std::size_t>(bw) * static_cast<std::size_t>(bh));
    for (int y = by0; y < by0 + bh; ++y) {
      for (int x = bx0; x < bx0 + bw; ++x) {
        const double v = SampleNormalized(img, x, y, c);
        if (std::isfinite(v)) samples.push_back(v);
      }
    }
    return MedianOf(std::move(samples));
  };

  struct BoxData {
    int i, j;
    double x, y;
    std::array<double, 3> medians{};
  };
  std::vector<BoxData> boxes;
  boxes.reserve(static_cast<std::size_t>(g * g));
  for (int j = 0; j < g; ++j) {
    for (int i = 0; i < g; ++i) {
      const double cx = (i + 0.5) * W / g;
      const double cy = (j + 0.5) * H / g;
      const int bx0 = std::clamp(static_cast<int>(std::lround(cx - bw * 0.5)), 0, std::max(0, W - bw));
      const int by0 = std::clamp(static_cast<int>(std::lround(cy - bh * 0.5)), 0, std::max(0, H - bh));
      BoxData b{i, j, (bx0 + bw * 0.5) / W, (by0 + bh * 0.5) / H, {}};
      for (int c = 0; c < nch; ++c) b.medians[static_cast<std::size_t>(c)] = boxMedian(bx0, by0, c);
      boxes.push_back(b);
    }
  }
  const int cx0 = std::clamp(static_cast<int>(std::lround(W * 0.5 - bw * 0.5)), 0, std::max(0, W - bw));
  const int cy0 = std::clamp(static_cast<int>(std::lround(H * 0.5 - bh * 0.5)), 0, std::max(0, H - bh));
  std::array<double, 3> centerMeds{};
  for (int c = 0; c < nch; ++c) centerMeds[static_cast<std::size_t>(c)] = boxMedian(cx0, cy0, c);

  auto det3 = [](const double M[3][3]) -> double {
    return M[0][0] * (M[1][1] * M[2][2] - M[1][2] * M[2][1])
         - M[0][1] * (M[1][0] * M[2][2] - M[1][2] * M[2][0])
         + M[0][2] * (M[1][0] * M[2][1] - M[1][1] * M[2][0]);
  };

  std::ostringstream chJson;
  chJson << '[';
  for (int c = 0; c < nch; ++c) {
    if (c > 0) chJson << ',';
    std::vector<double> corners;
    double minM = std::numeric_limits<double>::infinity();
    double maxM = -std::numeric_limits<double>::infinity();
    double S[3][3]{{0, 0, 0}, {0, 0, 0}, {0, 0, 0}};
    double t[3]{0, 0, 0};
    for (const auto& b : boxes) {
      const double m = b.medians[static_cast<std::size_t>(c)];
      if ((b.i == 0 || b.i == g - 1) && (b.j == 0 || b.j == g - 1)) corners.push_back(m);
      if (m < minM) minM = m;
      if (m > maxM) maxM = m;
      const double row[3]{1.0, b.x, b.y};
      for (int p = 0; p < 3; ++p) {
        for (int q = 0; q < 3; ++q) S[p][q] += row[p] * row[q];
        t[p] += row[p] * m;
      }
    }
    const double D = det3(S);
    std::string planeJson = "null";
    if (std::abs(D) > 1e-30) {
      auto solveCol = [&](int col) -> double {
        double M[3][3];
        for (int r = 0; r < 3; ++r)
          for (int k = 0; k < 3; ++k) M[r][k] = (k == col) ? t[r] : S[r][k];
        return det3(M) / D;
      };
      planeJson = "{\"a\":" + JsonNumber(solveCol(0)) +
                  ",\"bx\":" + JsonNumber(solveCol(1)) +
                  ",\"by\":" + JsonNumber(solveCol(2)) + "}";
    }
    const double center = centerMeds[static_cast<std::size_t>(c)];
    const double denom = std::max(std::abs(center), 1e-9);
    double cornerSpread = std::numeric_limits<double>::quiet_NaN();
    if (!corners.empty()) {
      const auto [lo, hi] = std::minmax_element(corners.begin(), corners.end());
      cornerSpread = *hi - *lo;
    }
    chJson << "{\"channel\":" << c
           << ",\"name\":" << JsonString(isColor ? kChNames[c] : "K")
           << ",\"centerMedian\":" << JsonNumber(center)
           << ",\"cornerMedians\":[";
    for (std::size_t k = 0; k < corners.size(); ++k) {
      if (k > 0) chJson << ',';
      chJson << JsonNumber(corners[k]);
    }
    chJson << "],\"cornerSpread\":" << JsonNumber(cornerSpread)
           << ",\"cornerSpreadPctOfCenter\":" << JsonNumber(std::isfinite(cornerSpread) ? 100.0 * cornerSpread / denom : std::numeric_limits<double>::quiet_NaN())
           << ",\"maxDeviationPct\":" << JsonNumber(100.0 * std::max(maxM - center, center - minM) / denom)
           << ",\"plane\":" << planeJson << '}';
  }
  chJson << ']';

  std::ostringstream boxJson;
  boxJson << '[';
  for (std::size_t k = 0; k < boxes.size(); ++k) {
    if (k > 0) boxJson << ',';
    const auto& b = boxes[k];
    boxJson << "{\"i\":" << b.i << ",\"j\":" << b.j
            << ",\"x\":" << JsonNumber(b.x) << ",\"y\":" << JsonNumber(b.y)
            << ",\"medians\":[";
    for (int c = 0; c < nch; ++c) {
      if (c > 0) boxJson << ',';
      boxJson << JsonNumber(b.medians[static_cast<std::size_t>(c)]);
    }
    boxJson << "]}";
  }
  boxJson << ']';

  std::ostringstream out;
  out << "{\"viewId\":" << JsonString(*viewIdOpt)
      << ",\"gridSize\":" << g
      << ",\"boxWidth\":" << bw
      << ",\"boxHeight\":" << bh
      << ",\"channels\":" << chJson.str()
      << ",\"boxes\":" << boxJson.str() << '}';
  return out.str();
}

// --- Native C++20 background neutrality analysis (native.image.neutrality) ---

std::string RunImageNeutrality(std::string_view argsJson) {
  const auto viewIdOpt = GetOptString(argsJson, "viewId");
  const auto modeOpt = GetOptString(argsJson, "mode");
  if (!viewIdOpt || viewIdOpt->empty()) throw std::runtime_error("viewId is required");
  const std::string mode = modeOpt.value_or("linear");
  if (mode != "linear" && mode != "poststretch") throw std::runtime_error("mode must be 'linear' or 'poststretch'");
  const std::string signalCh = GetOptString(argsJson, "signalChannel").value_or("R");
  const int scIdx = (signalCh == "G") ? 1 : (signalCh == "B") ? 2 : 0;
  const int targetSamples = std::clamp(GetIntOr(argsJson, "targetSamples", 150000), 1000, 1000000);

  pcl::View view = ResolveNativeView(*viewIdOpt);
  const pcl::ImageVariant img = view.Image();
  if (!img.IsColor()) throw std::runtime_error("neutrality measurement requires a color image");
  const int W = img.Width(), H = img.Height();
  const int stride = std::max(1, static_cast<int>(std::floor(std::sqrt(static_cast<double>(W) * H / targetSamples))));

  std::vector<double> R, G, B;
  const std::size_t est = static_cast<std::size_t>(((W + stride - 1) / stride) * ((H + stride - 1) / stride));
  R.reserve(est); G.reserve(est); B.reserve(est);
  for (int y = 0; y < H; y += stride) {
    for (int x = 0; x < W; x += stride) {
      const double rv = SampleNormalized(img, x, y, 0);
      const double gv = SampleNormalized(img, x, y, 1);
      const double bv = SampleNormalized(img, x, y, 2);
      if (std::isfinite(rv) && std::isfinite(gv) && std::isfinite(bv)) {
        R.push_back(rv); G.push_back(gv); B.push_back(bv);
      }
    }
  }
  const std::size_t n = R.size();

  if (mode == "linear") {
    std::vector<double> L(n);
    for (std::size_t i = 0; i < n; ++i) L[i] = (R[i] + G[i] + B[i]) / 3.0;
    const double Lmed = MedianOf(L);
    const double tol = 0.08 * std::abs(Lmed);
    std::vector<double> bR, bG, bB;
    for (std::size_t i = 0; i < n; ++i) {
      if (std::abs(L[i] - Lmed) <= tol) { bR.push_back(R[i]); bG.push_back(G[i]); bB.push_back(B[i]); }
    }
    const std::size_t bandCount = bR.size();
    const double mR = MedianOf(std::move(bR));
    const double mG = MedianOf(std::move(bG));
    const double mB = MedianOf(std::move(bB));
    const double mx = std::max({mR, mG, mB});
    const double mn = std::min({mR, mG, mB});
    const double avg = (mR + mG + mB) / 3.0;
    const double spreadPct = (std::isfinite(avg) && avg > 0.0) ? (100.0 * (mx - mn) / avg) : std::numeric_limits<double>::quiet_NaN();

    std::ostringstream out;
    out << "{\"viewId\":" << JsonString(*viewIdOpt)
        << ",\"mode\":\"linear\",\"samples\":" << n << ",\"stride\":" << stride
        << ",\"luminanceMedian\":" << JsonNumber(Lmed)
        << ",\"bandCount\":" << bandCount
        << ",\"perChannelMedian\":{\"R\":" << JsonNumber(mR)
        << ",\"G\":" << JsonNumber(mG) << ",\"B\":" << JsonNumber(mB) << '}'
        << ",\"spreadPct\":" << JsonNumber(spreadPct)
        << ",\"note\":\"spreadPct <= 1 = neutral. Valid PRE-stretch only; use mode:poststretch after stretching.\"}";
    return out.str();
  }

  std::vector<double> nearR, nearG, nearB, faint, bright;
  double satSum = 0.0;
  std::size_t satCount = 0;
  for (std::size_t i = 0; i < n; ++i) {
    const double ch[3]{R[i], G[i], B[i]};
    const double s = ch[scIdx];
    const double others = (ch[0] + ch[1] + ch[2] - s) * 0.5;
    const double rex = s - others;
    if (std::abs(rex) < 0.01) {
      nearR.push_back(R[i]); nearG.push_back(G[i]); nearB.push_back(B[i]);
      const double mx = std::max({ch[0], ch[1], ch[2]});
      const double mn = std::max(0.0, std::min({ch[0], ch[1], ch[2]}));
      if (mx > 0.0) { satSum += (mx - mn) / mx; ++satCount; }
    } else if (rex >= 0.02 && rex <= 0.05) {
      faint.push_back(s);
    } else if (rex > 0.05) {
      bright.push_back(s);
    }
  }
  const double bgChroma = satCount > 0 ? (satSum / static_cast<double>(satCount)) : std::numeric_limits<double>::quiet_NaN();
  const std::size_t nearCount = nearR.size();
  const std::size_t faintCount = faint.size();
  const std::size_t brightCount = bright.size();
  std::ostringstream out;
  out << "{\"viewId\":" << JsonString(*viewIdOpt)
      << ",\"mode\":\"poststretch\",\"signalChannel\":" << JsonString(signalCh)
      << ",\"samples\":" << n << ",\"stride\":" << stride
      << ",\"nearNeutral\":{\"count\":" << nearCount
      << ",\"perChannelMedian\":{\"R\":" << JsonNumber(MedianOf(std::move(nearR)))
      << ",\"G\":" << JsonNumber(MedianOf(std::move(nearG)))
      << ",\"B\":" << JsonNumber(MedianOf(std::move(nearB)))
      << "},\"bgChroma\":" << JsonNumber(bgChroma) << '}'
      << ",\"faint\":{\"count\":" << faintCount << ",\"signalMedian\":" << JsonNumber(MedianOf(std::move(faint))) << '}'
      << ",\"bright\":{\"count\":" << brightCount << ",\"signalMedian\":" << JsonNumber(MedianOf(std::move(bright))) << '}'
      << ",\"note\":\"bgChroma tracks neutrality post-stretch. faint/bright signalMedian: compare across before/after calls for the preservation ratio (~100% = preserved).\"}";
  return out.str();
}

// --- Native C++20 Scientific Metrics (noise_spectrum, color_spectrum, diff_audit, channel_regression, artifact_scan) ---

PlanarFloatImage ExtractPlanarSubgrid(const pcl::ImageVariant& img, int x0, int y0, int x1, int y1, int stride) {
  const int nCh = img.IsColor() ? std::min(img.NumberOfNominalChannels(), 3) : 1;
  const int step = std::max(1, stride);
  const int gw = std::max(1, (x1 - x0 + step - 1) / step);
  const int gh = std::max(1, (y1 - y0 + step - 1) / step);
  PlanarFloatImage out;
  out.width = gw;
  out.height = gh;
  out.channels = nCh;
  const std::size_t plane = static_cast<std::size_t>(gw) * static_cast<std::size_t>(gh);
  out.data.resize(plane * static_cast<std::size_t>(nCh), 0.0f);
  for (int c = 0; c < nCh; ++c) {
    float* dst = out.data.data() + static_cast<std::size_t>(c) * plane;
    for (int gy = 0; gy < gh; ++gy) {
      const int iy = std::min(img.Height() - 1, y0 + gy * step);
      float* row = dst + static_cast<std::size_t>(gy) * static_cast<std::size_t>(gw);
      for (int gx = 0; gx < gw; ++gx) {
        const int ix = std::min(img.Width() - 1, x0 + gx * step);
        const double v = SampleNormalized(img, ix, iy, c);
        row[gx] = std::isfinite(v) ? static_cast<float>(v) : 0.0f;
      }
    }
  }
  return out;
}

PlanarFloatImage ExtractPlanarBoxDownsampled(const pcl::ImageVariant& img, int x0, int y0, int x1, int y1, int maxEdge) {
  const int rw = std::max(1, x1 - x0);
  const int rh = std::max(1, y1 - y0);
  const int longE = std::max(rw, rh);
  if (longE <= maxEdge) return ExtractPlanarSubgrid(img, x0, y0, x1, y1, 1);
  const double scale = static_cast<double>(maxEdge) / static_cast<double>(longE);
  const int ow = std::max(16, static_cast<int>(std::round(rw * scale)));
  const int oh = std::max(16, static_cast<int>(std::round(rh * scale)));
  const int nCh = img.IsColor() ? std::min(img.NumberOfNominalChannels(), 3) : 1;
  PlanarFloatImage out;
  out.width = ow;
  out.height = oh;
  out.channels = nCh;
  const std::size_t plane = static_cast<std::size_t>(ow) * static_cast<std::size_t>(oh);
  out.data.resize(plane * static_cast<std::size_t>(nCh), 0.0f);
  const double sx = static_cast<double>(rw) / static_cast<double>(ow);
  const double sy = static_cast<double>(rh) / static_cast<double>(oh);
  for (int c = 0; c < nCh; ++c) {
    float* dst = out.data.data() + static_cast<std::size_t>(c) * plane;
    for (int y = 0; y < oh; ++y) {
      const int sy0 = std::min(y1 - 1, y0 + static_cast<int>(y * sy));
      const int sy1 = std::min(y1, std::max(sy0 + 1, y0 + static_cast<int>((y + 1) * sy)));
      for (int x = 0; x < ow; ++x) {
        const int sx0 = std::min(x1 - 1, x0 + static_cast<int>(x * sx));
        const int sx1 = std::min(x1, std::max(sx0 + 1, x0 + static_cast<int>((x + 1) * sx)));
        double sum = 0.0;
        int cnt = 0;
        for (int yy = sy0; yy < sy1; ++yy)
          for (int xx = sx0; xx < sx1; ++xx) { sum += SampleNormalized(img, xx, yy, c); ++cnt; }
        dst[static_cast<std::size_t>(y * ow + x)] = static_cast<float>(sum / std::max(1, cnt));
      }
    }
  }
  return out;
}

void CalibrateLinearStf(const pcl::ImageVariant& img, bool& isLinear, double& stfC0, double& stfM) {
  const int W = img.Width(), H = img.Height();
  const int ch = img.IsColor() ? 1 : 0;
  const int step = std::max(1, static_cast<int>(std::sqrt(static_cast<double>(W) * H / 100000.0)));
  std::vector<double> vals;
  vals.reserve(120000);
  for (int y = 0; y < H; y += step)
    for (int x = 0; x < W; x += step) vals.push_back(SampleNormalized(img, x, y, ch));
  const double gMed = MedianOf(vals);
  for (double& v : vals) v = std::abs(v - gMed);
  const double gMad = MedianOf(std::move(vals));
  isLinear = (gMed < 0.08);
  stfC0 = 0.0;
  stfM = 0.5;
  if (isLinear && gMad > 1e-7) {
    stfC0 = std::clamp(gMed - 2.8 * 1.4826 * gMad, 0.0, 1.0);
    const double xn = std::clamp((gMed - stfC0) / std::max(1e-7, 1.0 - stfC0), 1e-5, 0.9999);
    const double tb = 0.22;
    const double den = 2.0 * tb * xn - tb - xn;
    stfM = std::abs(den) > 1e-9 ? std::clamp((xn * (tb - 1.0)) / den, 1e-5, 0.9999) : 0.5;
  }
}

std::string RunImageNoiseSpectrum(std::string_view argsJson) {
  const auto viewIdOpt = GetOptString(argsJson, "viewId");
  if (!viewIdOpt || viewIdOpt->empty()) throw std::runtime_error("viewId is required");
  const auto baseOpt = GetOptString(argsJson, "baselineViewId");
  const auto rectOpt = GetOptRect(argsJson, "rect");

  pcl::View view = ResolveNativeView(*viewIdOpt);
  const pcl::ImageVariant img = view.Image();
  if (!img || img.IsComplexSample()) throw std::runtime_error("Unsupported complex or empty image");
  const int W = img.Width(), H = img.Height();

  std::optional<pcl::ImageVariant> baseImg;
  if (baseOpt && !baseOpt->empty()) {
    pcl::View bv = ResolveNativeView(*baseOpt);
    const pcl::ImageVariant bi = bv.Image();
    if (!bi || bi.IsComplexSample()) throw std::runtime_error("Unsupported baseline image");
    if (bi.Width() != W || bi.Height() != H) {
      throw std::runtime_error("Baseline view dimensions do not match target view");
    }
    baseImg = bi;
  }

  int x0 = 0, y0 = 0, x1 = W, y1 = H;
  std::string regionSource = "auto";
  if (rectOpt) {
    regionSource = "roi";
    x0 = std::clamp((*rectOpt)[0], 0, W - 1);
    y0 = std::clamp((*rectOpt)[1], 0, H - 1);
    x1 = std::clamp((*rectOpt)[2], x0 + 1, W);
    y1 = std::clamp((*rectOpt)[3], y0 + 1, H);
  } else if (W > 540 || H > 540) {
    const int mx = static_cast<int>(W * 0.08), my = static_cast<int>(H * 0.08);
    const int tw = std::min(512, std::max(128, (W - 2 * mx) / 3));
    const int th = std::min(512, std::max(128, (H - 2 * my) / 3));
    const int refCh = img.IsColor() ? 1 : 0;
    double bestScore = 1e18;
    int bx = mx, by = my;
    for (int gy = 0; gy < 3; ++gy) {
      const int cy = my + ((H - 2 * my - th) * gy) / 2;
      for (int gx = 0; gx < 3; ++gx) {
        const int cx = mx + ((W - 2 * mx - tw) * gx) / 2;
        std::vector<double> tv;
        tv.reserve(4096);
        const int st = std::max(1, std::min(tw, th) / 48);
        for (int yy = cy; yy < cy + th; yy += st)
          for (int xx = cx; xx < cx + tw; xx += st) tv.push_back(SampleNormalized(img, xx, yy, refCh));
        const double med = MedianOf(tv);
        for (double& v : tv) v = std::abs(v - med);
        const double mad = MedianOf(std::move(tv)) * 1.4826;
        const double score = med + 2.0 * mad;
        if (med > 1e-5 && score < bestScore) { bestScore = score; bx = cx; by = cy; }
      }
    }
    x0 = bx; y0 = by; x1 = bx + tw; y1 = by + th;
  }

  int pw = x1 - x0, ph = y1 - y0;
  if (pw > 768 || ph > 768) {
    const int cxm = (x0 + x1) / 2, cym = (y0 + y1) / 2;
    pw = std::min(768, pw); ph = std::min(768, ph);
    x0 = std::max(0, cxm - pw / 2);
    y0 = std::max(0, cym - ph / 2);
    x1 = x0 + pw; y1 = y0 + ph;
  }
  if (pw < 32 || ph < 32) throw std::runtime_error("Patch too small for multiscale noise_spectrum");

  bool isLinear = false;
  double stfC0 = 0.0, stfM = 0.5;
  CalibrateLinearStf(baseImg ? *baseImg : img, isLinear, stfC0, stfM);

  const PlanarFloatImage candPatch = ExtractPlanarSubgrid(img, x0, y0, x1, y1, 1);
  if (baseImg) {
    const PlanarFloatImage basePatch = ExtractPlanarSubgrid(*baseImg, x0, y0, x1, y1, 1);
    return sci::ComputeNoiseSpectrumJson(candPatch, *viewIdOpt, {x0, y0, x1, y1}, regionSource,
                                         isLinear, stfC0, stfM, &basePatch, *baseOpt);
  }
  return sci::ComputeNoiseSpectrumJson(candPatch, *viewIdOpt, {x0, y0, x1, y1}, regionSource,
                                       isLinear, stfC0, stfM);
}

std::string RunImageColorSpectrum(std::string_view argsJson) {
  const auto viewIdOpt = GetOptString(argsJson, "viewId");
  if (!viewIdOpt || viewIdOpt->empty()) throw std::runtime_error("viewId is required");
  const auto rectOpt = GetOptRect(argsJson, "rect");
  const auto refPathOpt = GetOptString(argsJson, "referencePath");
  const bool includeBg = GetBoolOr(argsJson, "includeBackground", false);
  const int targetSamples = std::clamp(GetIntOr(argsJson, "targetSamples", 180000), 1000, 1000000);

  pcl::View view = ResolveNativeView(*viewIdOpt);
  const pcl::ImageVariant img = view.Image();
  if (!img || img.IsComplexSample() || !img.IsColor() || img.NumberOfNominalChannels() < 3) {
    throw std::runtime_error("color_spectrum requires a 3-channel RGB image");
  }
  const int W = img.Width(), H = img.Height();
  int x0 = 0, y0 = 0, x1 = W, y1 = H;
  if (rectOpt) {
    x0 = std::clamp((*rectOpt)[0], 0, W - 1);
    y0 = std::clamp((*rectOpt)[1], 0, H - 1);
    x1 = std::clamp((*rectOpt)[2], x0 + 1, W);
    y1 = std::clamp((*rectOpt)[3], y0 + 1, H);
  }
  const double area = static_cast<double>(x1 - x0) * static_cast<double>(y1 - y0);
  const int stride = std::max(1, static_cast<int>(std::floor(std::sqrt(area / static_cast<double>(targetSamples)))));
  const PlanarFloatImage grid = ExtractPlanarSubgrid(img, x0, y0, x1, y1, stride);

  if (refPathOpt && !refPathOpt->empty()) {
    pcl::Bitmap bmp;
    bmp.Load(pcl::IsoString(refPathOpt->c_str()).UTF8ToUTF16());
    if (bmp.IsNull() || bmp.Width() < 4 || bmp.Height() < 4) {
      throw std::runtime_error("Could not decode reference image via pcl::Bitmap: " + *refPathOpt);
    }
    const int rw = bmp.Width(), rh = bmp.Height();
    const int rStride = std::max(1, static_cast<int>(std::floor(std::sqrt(static_cast<double>(rw) * rh / static_cast<double>(targetSamples)))));
    const int rgw = std::max(1, (rw + rStride - 1) / rStride);
    const int rgh = std::max(1, (rh + rStride - 1) / rStride);
    PlanarFloatImage refGrid;
    refGrid.width = rgw; refGrid.height = rgh; refGrid.channels = 3;
    const std::size_t rPlane = static_cast<std::size_t>(rgw) * static_cast<std::size_t>(rgh);
    refGrid.data.resize(rPlane * 3, 0.0f);
    for (int gy = 0; gy < rgh; ++gy) {
      const int iy = std::min(rh - 1, gy * rStride);
      for (int gx = 0; gx < rgw; ++gx) {
        const int ix = std::min(rw - 1, gx * rStride);
        const pcl::RGBA px = bmp.Pixel(ix, iy);
        const std::size_t i = static_cast<std::size_t>(gy * rgw + gx);
        refGrid.data[i] = static_cast<float>(pcl::Red(px)) / 255.0f;
        refGrid.data[rPlane + i] = static_cast<float>(pcl::Green(px)) / 255.0f;
        refGrid.data[2 * rPlane + i] = static_cast<float>(pcl::Blue(px)) / 255.0f;
      }
    }
    return sci::ComputeColorSpectrumJson(grid, *viewIdOpt, {x0, y0, x1, y1}, includeBg, &refGrid, *refPathOpt, rw, rh);
  }
  return sci::ComputeColorSpectrumJson(grid, *viewIdOpt, {x0, y0, x1, y1}, includeBg);
}

std::string RunImageDiffAudit(std::string_view argsJson) {
  const auto viewIdOpt = GetOptString(argsJson, "viewId");
  const auto baseIdOpt = GetOptString(argsJson, "baselineViewId");
  if (!viewIdOpt || viewIdOpt->empty()) throw std::runtime_error("viewId is required");
  if (!baseIdOpt || baseIdOpt->empty()) throw std::runtime_error("baselineViewId is required for diff_audit");
  const auto truthIdOpt = GetOptString(argsJson, "truthViewId");
  const auto rectOpt = GetOptRect(argsJson, "rect");

  pcl::View candV = ResolveNativeView(*viewIdOpt);
  pcl::View baseV = ResolveNativeView(*baseIdOpt);
  const pcl::ImageVariant candImg = candV.Image();
  const pcl::ImageVariant baseImg = baseV.Image();
  if (!candImg || !baseImg || candImg.IsComplexSample() || baseImg.IsComplexSample()) {
    throw std::runtime_error("Unsupported complex or empty image");
  }
  const int W = baseImg.Width(), H = baseImg.Height();
  if (candImg.Width() != W || candImg.Height() != H) {
    throw std::runtime_error("Candidate view dimensions do not match baselineViewId");
  }
  int x0 = 0, y0 = 0, x1 = W, y1 = H;
  if (rectOpt) {
    x0 = std::clamp((*rectOpt)[0], 0, W - 1);
    y0 = std::clamp((*rectOpt)[1], 0, H - 1);
    x1 = std::clamp((*rectOpt)[2], x0 + 1, W);
    y1 = std::clamp((*rectOpt)[3], y0 + 1, H);
  }
  const PlanarFloatImage bGrid = ExtractPlanarBoxDownsampled(baseImg, x0, y0, x1, y1, 1024);
  const PlanarFloatImage cGrid = ExtractPlanarBoxDownsampled(candImg, x0, y0, x1, y1, 1024);
  if (truthIdOpt && !truthIdOpt->empty()) {
    pcl::View tv = ResolveNativeView(*truthIdOpt);
    const pcl::ImageVariant tImg = tv.Image();
    if (!tImg || tImg.IsComplexSample() || tImg.Width() != W || tImg.Height() != H) {
      throw std::runtime_error("truthViewId dimensions must match baselineViewId");
    }
    const PlanarFloatImage tGrid = ExtractPlanarBoxDownsampled(tImg, x0, y0, x1, y1, 1024);
    return sci::ComputeDiffAuditJson(bGrid, cGrid, *baseIdOpt, *viewIdOpt, {x0, y0, x1, y1}, &tGrid, *truthIdOpt);
  }
  return sci::ComputeDiffAuditJson(bGrid, cGrid, *baseIdOpt, *viewIdOpt, {x0, y0, x1, y1});
}

std::string RunImageChannelRegression(std::string_view argsJson) {
  const auto viewIdOpt = GetOptString(argsJson, "viewId");
  const auto refIdOpt = GetOptString(argsJson, "referenceViewId");
  if (!viewIdOpt || viewIdOpt->empty()) throw std::runtime_error("viewId is required");
  if (!refIdOpt || refIdOpt->empty()) throw std::runtime_error("referenceViewId is required for channel_regression");
  const std::string mode = GetOptString(argsJson, "mode").value_or("pcs_continuum");
  if (mode != "pcs_continuum" && mode != "hdr_scale") {
    throw std::runtime_error("mode must be 'pcs_continuum' or 'hdr_scale'");
  }
  const auto rectOpt = GetOptRect(argsJson, "rect");
  const int targetSamples = std::clamp(GetIntOr(argsJson, "targetSamples", 120000), 1000, 1000000);

  pcl::View tv = ResolveNativeView(*viewIdOpt);
  pcl::View rv = ResolveNativeView(*refIdOpt);
  const pcl::ImageVariant tImg = tv.Image();
  const pcl::ImageVariant rImg = rv.Image();
  if (!tImg || !rImg || tImg.IsComplexSample() || rImg.IsComplexSample()) {
    throw std::runtime_error("Unsupported complex or empty image");
  }
  const int W = tImg.Width(), H = tImg.Height();
  if (rImg.Width() != W || rImg.Height() != H) {
    throw std::runtime_error("referenceViewId dimensions do not match target viewId");
  }
  int x0 = 0, y0 = 0, x1 = W, y1 = H;
  if (rectOpt) {
    x0 = std::clamp((*rectOpt)[0], 0, W - 1);
    y0 = std::clamp((*rectOpt)[1], 0, H - 1);
    x1 = std::clamp((*rectOpt)[2], x0 + 1, W);
    y1 = std::clamp((*rectOpt)[3], y0 + 1, H);
  }
  const double area = static_cast<double>(x1 - x0) * static_cast<double>(y1 - y0);
  const int stride = std::max(1, static_cast<int>(std::floor(std::sqrt(area / static_cast<double>(targetSamples)))));
  const bool tCol = tImg.IsColor() && tImg.NumberOfNominalChannels() >= 3;
  const bool rCol = rImg.IsColor() && rImg.NumberOfNominalChannels() >= 3;

  std::vector<double> xVals, yVals;
  xVals.reserve(static_cast<std::size_t>(targetSamples) + 1024);
  yVals.reserve(static_cast<std::size_t>(targetSamples) + 1024);
  for (int y = y0; y < y1; y += stride) {
    for (int x = x0; x < x1; x += stride) {
      const double xv = rCol
          ? (0.2126 * SampleNormalized(rImg, x, y, 0) + 0.7152 * SampleNormalized(rImg, x, y, 1) + 0.0722 * SampleNormalized(rImg, x, y, 2))
          : SampleNormalized(rImg, x, y, 0);
      const double yv = tCol
          ? (0.2126 * SampleNormalized(tImg, x, y, 0) + 0.7152 * SampleNormalized(tImg, x, y, 1) + 0.0722 * SampleNormalized(tImg, x, y, 2))
          : SampleNormalized(tImg, x, y, 0);
      if (std::isfinite(xv) && std::isfinite(yv)) {
        xVals.push_back(xv);
        yVals.push_back(yv);
      }
    }
  }
  return sci::ComputeChannelRegressionJson(xVals, yVals, *viewIdOpt, *refIdOpt, mode, {x0, y0, x1, y1});
}

std::string RunImageArtifactScan(std::string_view argsJson) {
  const auto viewIdOpt = GetOptString(argsJson, "viewId");
  if (!viewIdOpt || viewIdOpt->empty()) throw std::runtime_error("viewId is required");
  const int maxTrails = std::clamp(GetIntOr(argsJson, "maxTrails", 8), 1, 32);
  const double trailSnr = std::clamp(GetDoubleOr(argsJson, "trailSnrThreshold", 6.0), 3.0, 30.0);
  const int maxHaloStars = std::clamp(GetIntOr(argsJson, "maxHaloStars", 8), 1, 32);
  const int maxHaloRadius = std::clamp(GetIntOr(argsJson, "maxHaloRadiusPx", 120), 30, 300);

  pcl::View view = ResolveNativeView(*viewIdOpt);
  const pcl::ImageVariant img = view.Image();
  if (!img || img.IsComplexSample()) throw std::runtime_error("Unsupported complex or empty image");
  const int W = img.Width(), H = img.Height();
  // Extract full-res mono luminance directly (4 bytes/px: 26MP = ~100MB, ~25ms) for exact trail & halo coordinates.
  PlanarFloatImage fullMono;
  fullMono.width = W;
  fullMono.height = H;
  fullMono.channels = 1;
  fullMono.data.resize(static_cast<std::size_t>(W) * static_cast<std::size_t>(H), 0.0f);
  const bool col = img.IsColor() && img.NumberOfNominalChannels() >= 3;
  for (int y = 0; y < H; ++y) {
    float* row = fullMono.data.data() + static_cast<std::size_t>(y) * static_cast<std::size_t>(W);
    for (int x = 0; x < W; ++x) {
      const double lv = col
          ? (0.2126 * SampleNormalized(img, x, y, 0) + 0.7152 * SampleNormalized(img, x, y, 1) + 0.0722 * SampleNormalized(img, x, y, 2))
          : SampleNormalized(img, x, y, 0);
      row[x] = std::isfinite(lv) ? static_cast<float>(lv) : 0.0f;
    }
  }
  return sci::ComputeArtifactScanJson(fullMono, *viewIdOpt, maxTrails, trailSnr, maxHaloStars, maxHaloRadius);
}

} // namespace

NativeRequestInspection InspectNativeRequest(
    std::string_view requestJson,
    std::string_view expectedId,
    std::string_view expectedSessionId,
    std::string_view expectedProtocol) {
  try {
    JsonCursor cur(requestJson);
    if (!cur.Consume('{')) return {NativeRequestInspection::Kind::NotNative, {}, {}, {}};
    std::optional<std::string> protocol, id, operation, sessionId;
    std::optional<std::string_view> argsRaw;
    bool hasUnknownKey = false;
    std::string unknownKey;
    if (!cur.Consume('}')) {
      do {
        const std::string key = cur.ReadString();
        if (!cur.Consume(':')) return {NativeRequestInspection::Kind::NotNative, {}, {}, {}};
        const std::string_view val = cur.CaptureValue();
        if (key == "type") {
          JsonCursor vc(val);
          const auto t = vc.ReadString();
          if (t != "request") { hasUnknownKey = true; unknownKey = "type"; }
        }
        else if (key == "protocol") { JsonCursor vc(val); protocol = vc.ReadString(); }
        else if (key == "id") { JsonCursor vc(val); id = vc.ReadString(); }
        else if (key == "operation") { JsonCursor vc(val); operation = vc.ReadString(); }
        else if (key == "sessionId") { JsonCursor vc(val); sessionId = vc.ReadString(); }
        else if (key == "arguments") { argsRaw = val; }
        else { hasUnknownKey = true; unknownKey = key; }
      } while (cur.Consume(','));
      if (!cur.Consume('}')) return {NativeRequestInspection::Kind::NotNative, {}, {}, {}};
    }
    if (!operation || operation->rfind("native.", 0) != 0) {
      return {NativeRequestInspection::Kind::NotNative, {}, {}, {}};
    }
    if (!protocol || *protocol != expectedProtocol) {
      return {NativeRequestInspection::Kind::Rejected, {}, "PROTOCOL_MISMATCH",
              std::string("Request protocol must be ") + std::string(expectedProtocol)};
    }
    if (!id || *id != expectedId) {
      return {NativeRequestInspection::Kind::Rejected, {}, "ID_MISMATCH",
              "Request id must match dispatch context id"};
    }
    if (hasUnknownKey) {
      return {NativeRequestInspection::Kind::Rejected, {}, "INVALID_ARGUMENTS",
              "request has unsupported field " + unknownKey};
    }
    if (!sessionId || sessionId->size() != 32) {
      return {NativeRequestInspection::Kind::Rejected, {}, "SESSION_REQUIRED",
              "Request must name the runtime session"};
    }
    if (*sessionId != expectedSessionId) {
      return {NativeRequestInspection::Kind::Rejected, {}, "SESSION_MISMATCH",
              "Request belongs to a different runtime session"};
    }
    if (!argsRaw || argsRaw->empty() || (*argsRaw)[0] != '{') {
      return {NativeRequestInspection::Kind::Rejected, {}, "INVALID_ARGUMENTS",
              "arguments must be a JSON object"};
    }
    const std::string& op = *operation;
    if (op != "native.process.catalog" && op != "native.process.metadata" &&
        op != "native.image.psf" && op != "native.image.histogram" && op != "native.image.wcs" &&
        op != "native.image.render" && op != "native.image.gradient" && op != "native.image.neutrality" &&
        op != "native.image.noise_spectrum" && op != "native.image.color_spectrum" &&
        op != "native.image.diff_audit" && op != "native.image.channel_regression" &&
        op != "native.image.artifact_scan") {
      return {NativeRequestInspection::Kind::Rejected, {}, "UNKNOWN_OPERATION",
              "Unknown native PCL operation: " + op};
    }
    if (op == "native.process.metadata") {
      const auto pid = GetOptString(*argsRaw, "processId");
      if (!pid || pid->empty()) {
        return {NativeRequestInspection::Kind::Rejected, {}, "INVALID_ARGUMENTS", "arguments.processId must be non-empty"};
      }
    } else if (op == "native.image.psf" || op == "native.image.histogram" || op == "native.image.wcs" ||
               op == "native.image.render" || op == "native.image.gradient" || op == "native.image.neutrality" ||
               op == "native.image.noise_spectrum" || op == "native.image.color_spectrum" ||
               op == "native.image.diff_audit" || op == "native.image.channel_regression" ||
               op == "native.image.artifact_scan") {
      const auto vid = GetOptString(*argsRaw, "viewId");
      if (!vid || vid->empty()) {
        return {NativeRequestInspection::Kind::Rejected, {}, "INVALID_ARGUMENTS", "arguments.viewId must be non-empty"};
      }
      if (op == "native.image.diff_audit") {
        const auto bid = GetOptString(*argsRaw, "baselineViewId");
        if (!bid || bid->empty()) {
          return {NativeRequestInspection::Kind::Rejected, {}, "INVALID_ARGUMENTS", "arguments.baselineViewId must be non-empty"};
        }
      }
      if (op == "native.image.channel_regression") {
        const auto rid = GetOptString(*argsRaw, "referenceViewId");
        if (!rid || rid->empty()) {
          return {NativeRequestInspection::Kind::Rejected, {}, "INVALID_ARGUMENTS", "arguments.referenceViewId must be non-empty"};
        }
      }
      if (op == "native.image.render") {
        const auto outPath = GetOptString(*argsRaw, "outputPath");
        if (!outPath || outPath->empty()) {
          return {NativeRequestInspection::Kind::Rejected, {}, "INVALID_ARGUMENTS", "arguments.outputPath must be non-empty"};
        }
      }
      if (op == "native.image.psf") {
        const auto pt = GetOptString(*argsRaw, "psfType");
        if (pt && *pt != "moffat" && *pt != "moffat4" && *pt != "moffat25" && *pt != "gaussian") {
          return {NativeRequestInspection::Kind::Rejected, {}, "INVALID_ARGUMENTS",
                  "arguments.psfType must be moffat, moffat4, moffat25 or gaussian"};
        }
      }
    }
    std::string payload = "{\"operation\":" + JsonString(op) + ",\"arguments\":" + std::string(*argsRaw) + "}";
    return {NativeRequestInspection::Kind::Ready, std::move(payload), {}, {}};
  } catch (...) {
    // Malformed JSON falls back cleanly to standard PJSR parser so error codes stay 100% consistent.
    return {NativeRequestInspection::Kind::NotNative, {}, {}, {}};
  }
}

bool ValidateReceiptNative(
    std::string_view receiptJson,
    std::string_view expectedId,
    std::string_view expectedProtocol) {
  try {
    JsonCursor cur(receiptJson);
    if (!cur.Consume('{')) return false;
    std::optional<std::string> protocol, id, outcome, execution;
    bool hasData = false;
    bool hasError = false;
    std::string_view errorRaw;
    if (!cur.Consume('}')) {
      do {
        const std::string key = cur.ReadString();
        if (!cur.Consume(':')) return false;
        const std::string_view val = cur.CaptureValue();
        if (key == "protocol") { JsonCursor vc(val); protocol = vc.ReadString(); }
        else if (key == "id") { JsonCursor vc(val); id = vc.ReadString(); }
        else if (key == "outcome") { JsonCursor vc(val); outcome = vc.ReadString(); }
        else if (key == "execution") { JsonCursor vc(val); execution = vc.ReadString(); }
        else if (key == "data") { hasData = true; }
        else if (key == "error") { hasError = true; errorRaw = val; }
        else { return false; }
      } while (cur.Consume(','));
      if (!cur.Consume('}')) return false;
    }
    cur.SkipWs();
    if (cur.Peek() != '\0') return false;
    if (!protocol || *protocol != expectedProtocol) return false;
    if (!id || *id != expectedId) return false;
    if (!outcome || !execution) return false;

    if (*outcome == "succeeded") {
      return *execution == "finished" && hasData && !hasError;
    }
    if (*outcome != "failed" && *outcome != "unknown") return false;
    if (hasData || !hasError || errorRaw.empty() || errorRaw[0] != '{') return false;

    JsonCursor ecur(errorRaw);
    if (!ecur.Consume('{')) return false;
    std::optional<std::string> errCode, errMsg;
    if (!ecur.Consume('}')) {
      do {
        const std::string ek = ecur.ReadString();
        if (!ecur.Consume(':')) return false;
        const std::string_view ev = ecur.CaptureValue();
        if (ek == "code") { JsonCursor vc(ev); errCode = vc.ReadString(); }
        else if (ek == "message") { JsonCursor vc(ev); errMsg = vc.ReadString(); }
        else if (ek == "details") { /* already syntactically validated by CaptureValue */ }
        else { return false; }
      } while (ecur.Consume(','));
      if (!ecur.Consume('}')) return false;
    }
    if (!errCode || errCode->empty() || !errMsg) return false;
    if (*outcome == "unknown") return *execution == "started" && *errCode == "UNKNOWN_OUTCOME";
    return *execution == "not_started" || *execution == "finished";
  } catch (...) {
    return false;
  }
}

NativeOpResult ExecuteNativeOperation(std::string_view payloadJson) {
  try {
    const auto op = GetOptString(payloadJson, "operation");
    const auto args = FindField(payloadJson, "arguments");
    if (!op || !args) {
      return {false, {}, "INVALID_NATIVE_DISPATCH", "Missing operation or arguments in native dispatch payload"};
    }
    std::string data;
    if (*op == "native.process.catalog") data = RunProcessCatalog(*args);
    else if (*op == "native.process.metadata") data = RunProcessMetadata(*args);
    else if (*op == "native.image.psf") data = RunImagePsf(*args);
    else if (*op == "native.image.histogram") data = RunImageHistogram(*args);
    else if (*op == "native.image.wcs") data = RunImageWcs(*args);
    else if (*op == "native.image.render") data = RunImageRender(*args);
    else if (*op == "native.image.gradient") data = RunImageGradient(*args);
    else if (*op == "native.image.neutrality") data = RunImageNeutrality(*args);
    else if (*op == "native.image.noise_spectrum") data = RunImageNoiseSpectrum(*args);
    else if (*op == "native.image.color_spectrum") data = RunImageColorSpectrum(*args);
    else if (*op == "native.image.diff_audit") data = RunImageDiffAudit(*args);
    else if (*op == "native.image.channel_regression") data = RunImageChannelRegression(*args);
    else if (*op == "native.image.artifact_scan") data = RunImageArtifactScan(*args);
    else return {false, {}, "UNKNOWN_OPERATION", "Unknown native PCL operation: " + *op};
    return {true, std::move(data), {}, {}};
  } catch (const pcl::Exception& ex) {
    return {false, {}, "PCL_ERROR", ToUtf8(ex.Message())};
  } catch (const std::exception& ex) {
    return {false, {}, "NATIVE_OPERATION_FAILED", ex.what()};
  } catch (...) {
    return {false, {}, "NATIVE_OPERATION_FAILED", "Unknown native C++ exception"};
  }
}

} // namespace bifrost
