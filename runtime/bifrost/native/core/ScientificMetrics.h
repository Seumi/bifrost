#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <iomanip>
#include <limits>
#include <locale>
#include <numeric>
#include <sstream>
#include <string>
#include <string_view>
#include <vector>

namespace bifrost {

struct PlanarFloatImage {
  int width = 0;
  int height = 0;
  int channels = 1; // 1 (mono) or 3 (RGB)
  // Planar channel-major: data[c * width * height + y * width + x], normalized [0, 1]
  std::vector<float> data;

  bool empty() const {
    return width <= 0 || height <= 0 || channels <= 0 ||
           data.size() < static_cast<std::size_t>(width) * static_cast<std::size_t>(height) *
                             static_cast<std::size_t>(channels);
  }

  float at(int x, int y, int c = 0) const {
    const std::size_t plane = static_cast<std::size_t>(width) * static_cast<std::size_t>(height);
    return data[static_cast<std::size_t>(c) * plane +
                static_cast<std::size_t>(y) * static_cast<std::size_t>(width) +
                static_cast<std::size_t>(x)];
  }
};

namespace sci {

inline std::string EscJson(std::string_view s) {
  std::string out;
  out.reserve(s.size() + 2);
  out.push_back('"');
  for (unsigned char c : s) {
    switch (c) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\b': out += "\\b"; break;
      case '\f': out += "\\f"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:
        if (c < 0x20) {
          char buf[8];
          std::snprintf(buf, sizeof(buf), "\\u%04x", static_cast<unsigned>(c));
          out += buf;
        } else {
          out.push_back(static_cast<char>(c));
        }
    }
  }
  out.push_back('"');
  return out;
}

inline std::string FmtNum(double v, int decimals = 4) {
  if (!std::isfinite(v)) return "null";
  const double p = std::pow(10.0, decimals);
  double r = std::round(v * p) / p;
  if (r == 0.0) r = 0.0; // avoid -0
  std::ostringstream os;
  os.imbue(std::locale::classic());
  os << std::fixed << std::setprecision(decimals) << r;
  std::string s = os.str();
  if (s.find('.') != std::string::npos) {
    while (!s.empty() && s.back() == '0') s.pop_back();
    if (!s.empty() && s.back() == '.') s.pop_back();
  }
  return s.empty() ? "0" : s;
}

inline double MedianVec(std::vector<double> v) {
  if (v.empty()) return 0.0;
  const std::size_t mid = v.size() / 2;
  std::nth_element(v.begin(), v.begin() + static_cast<std::ptrdiff_t>(mid), v.end());
  return v[mid];
}

inline double PercentileVec(std::vector<double> v, double q) {
  if (v.empty()) return 0.0;
  const double qc = std::clamp(q, 0.0, 1.0);
  const std::size_t idx = static_cast<std::size_t>(qc * static_cast<double>(v.size() - 1));
  std::nth_element(v.begin(), v.begin() + static_cast<std::ptrdiff_t>(idx), v.end());
  return v[idx];
}

inline float SrgbToLin(float s) {
  const float c = std::clamp(s, 0.0f, 1.0f);
  return c <= 0.04045f ? c / 12.92f : std::pow((c + 0.055f) / 1.055f, 2.4f);
}

inline float LabF(float t) {
  return t > 0.0088564516f ? std::cbrt(t) : (7.787037037f * t + 16.0f / 116.0f);
}

inline float MtfFn(float x, float m) {
  if (x <= 0.0f) return 0.0f;
  if (x >= 1.0f) return 1.0f;
  return ((m - 1.0f) * x) / (((2.0f * m - 1.0f) * x) - m);
}

inline void RgbToHsl(float r, float g, float b, float& h, float& s, float& l) {
  const float mx = std::max({r, g, b});
  const float mn = std::min({r, g, b});
  l = 0.5f * (mx + mn);
  const float d = mx - mn;
  if (d <= 1e-6f) {
    h = 0.0f;
    s = 0.0f;
    return;
  }
  s = l > 0.5f ? d / std::max(1e-6f, 2.0f - mx - mn) : d / std::max(1e-6f, mx + mn);
  if (mx == r) h = ((g - b) / d + (g < b ? 6.0f : 0.0f)) * 60.0f;
  else if (mx == g) h = ((b - r) / d + 2.0f) * 60.0f;
  else h = ((r - g) / d + 4.0f) * 60.0f;
  h = std::fmod(h + 360.0f, 360.0f);
}

inline void RgbToLab(float r, float g, float b, float& L, float& a, float& bb) {
  const float rl = SrgbToLin(r);
  const float gl = SrgbToLin(g);
  const float bl = SrgbToLin(b);
  const float Y = 0.2126729f * rl + 0.7151522f * gl + 0.0721750f * bl;
  const float fy = LabF(Y);
  L = 116.0f * fy - 16.0f;
  const float X = (0.4124564f * rl + 0.3575761f * gl + 0.1804375f * bl) / 0.95047f;
  const float Z = (0.0193339f * rl + 0.1191920f * gl + 0.9503041f * bl) / 1.08883f;
  a = 500.0f * (LabF(X) - fy);
  bb = 200.0f * (fy - LabF(Z));
}

inline void B3Smooth2D(const std::vector<float>& src, std::vector<float>& tmp,
                       std::vector<float>& dst, int w, int h, int step) {
  const int s1 = step, s2 = step * 2, maxX = w - 1, maxY = h - 1;
  for (int y = 0; y < h; ++y) {
    const int r = y * w;
    for (int x = 0; x < w; ++x) {
      const int xm2 = x >= s2 ? x - s2 : 0;
      const int xm1 = x >= s1 ? x - s1 : 0;
      const int xp1 = x + s1 <= maxX ? x + s1 : maxX;
      const int xp2 = x + s2 <= maxX ? x + s2 : maxX;
      tmp[static_cast<std::size_t>(r + x)] =
          (src[static_cast<std::size_t>(r + xm2)] + 4.0f * src[static_cast<std::size_t>(r + xm1)] +
           6.0f * src[static_cast<std::size_t>(r + x)] + 4.0f * src[static_cast<std::size_t>(r + xp1)] +
           src[static_cast<std::size_t>(r + xp2)]) * 0.0625f;
    }
  }
  for (int y = 0; y < h; ++y) {
    const int ym2 = (y >= s2 ? y - s2 : 0) * w;
    const int ym1 = (y >= s1 ? y - s1 : 0) * w;
    const int ry = y * w;
    const int yp1 = (y + s1 <= maxY ? y + s1 : maxY) * w;
    const int yp2 = (y + s2 <= maxY ? y + s2 : maxY) * w;
    for (int x = 0; x < w; ++x) {
      dst[static_cast<std::size_t>(ry + x)] =
          (tmp[static_cast<std::size_t>(ym2 + x)] + 4.0f * tmp[static_cast<std::size_t>(ym1 + x)] +
           6.0f * tmp[static_cast<std::size_t>(ry + x)] + 4.0f * tmp[static_cast<std::size_t>(yp1 + x)] +
           tmp[static_cast<std::size_t>(yp2 + x)]) * 0.0625f;
    }
  }
}

inline void BoxBlur2D(const std::vector<float>& src, std::vector<float>& dst, int w, int h, int radius) {
  std::vector<float> tmp(static_cast<std::size_t>(w) * static_cast<std::size_t>(h), 0.0f);
  dst.assign(static_cast<std::size_t>(w) * static_cast<std::size_t>(h), 0.0f);
  const int r = std::max(1, radius);
  for (int y = 0; y < h; ++y) {
    const int row = y * w;
    double sum = 0.0;
    for (int k = -r; k <= r; ++k) sum += src[static_cast<std::size_t>(row + std::clamp(k, 0, w - 1))];
    const double inv = 1.0 / static_cast<double>(2 * r + 1);
    for (int x = 0; x < w; ++x) {
      tmp[static_cast<std::size_t>(row + x)] = static_cast<float>(sum * inv);
      const int xOld = std::clamp(x - r, 0, w - 1);
      const int xNew = std::clamp(x + r + 1, 0, w - 1);
      sum += src[static_cast<std::size_t>(row + xNew)] - src[static_cast<std::size_t>(row + xOld)];
    }
  }
  for (int x = 0; x < w; ++x) {
    double sum = 0.0;
    for (int k = -r; k <= r; ++k) sum += tmp[static_cast<std::size_t>(std::clamp(k, 0, h - 1) * w + x)];
    const double inv = 1.0 / static_cast<double>(2 * r + 1);
    for (int y = 0; y < h; ++y) {
      dst[static_cast<std::size_t>(y * w + x)] = static_cast<float>(sum * inv);
      const int yOld = std::clamp(y - r, 0, h - 1);
      const int yNew = std::clamp(y + r + 1, 0, h - 1);
      sum += tmp[static_cast<std::size_t>(yNew * w + x)] - tmp[static_cast<std::size_t>(yOld * w + x)];
    }
  }
}

inline std::vector<float> ExtractLuminancePlane(const PlanarFloatImage& img) {
  const std::size_t n = static_cast<std::size_t>(img.width) * static_cast<std::size_t>(img.height);
  std::vector<float> lum(n, 0.0f);
  if (img.channels >= 3) {
    const float* r = img.data.data();
    const float* g = img.data.data() + n;
    const float* b = img.data.data() + 2 * n;
    for (std::size_t i = 0; i < n; ++i) {
      const float rv = std::isfinite(r[i]) ? std::clamp(r[i], 0.0f, 1.0f) : 0.0f;
      const float gv = std::isfinite(g[i]) ? std::clamp(g[i], 0.0f, 1.0f) : 0.0f;
      const float bv = std::isfinite(b[i]) ? std::clamp(b[i], 0.0f, 1.0f) : 0.0f;
      lum[i] = 0.2126f * rv + 0.7152f * gv + 0.0722f * bv;
    }
  } else {
    for (std::size_t i = 0; i < n; ++i) {
      const float v = img.data[i];
      lum[i] = std::isfinite(v) ? std::clamp(v, 0.0f, 1.0f) : 0.0f;
    }
  }
  return lum;
}

// ---------------------------------------------------------------------------
// 1. Multi-Scale CIE L*a*b* Wavelet Noise Spectrum (with optional baseline retention)
// ---------------------------------------------------------------------------

struct NoiseBandStats {
  const char* key;
  const char* scale;
  const char* label;
  double lumaDeltaE = 0.0;
  double chromaDeltaE = 0.0;
  double totalDeltaE = 0.0;
  double darkDipP90 = 0.0;
  double skewness = 0.0;
  double darkPitFractionPct = 0.0;
};

inline std::array<NoiseBandStats, 4> AnalyzeNoisePatch(
    const PlanarFloatImage& patch, bool isLinear, double stfC0, double stfM) {
  const int pw = patch.width, ph = patch.height;
  const bool isColor = patch.channels >= 3;
  const std::size_t n = static_cast<std::size_t>(pw) * static_cast<std::size_t>(ph);

  auto toDisplay = [&](float v) -> float {
    const float c = std::isfinite(v) ? std::clamp(v, 0.0f, 1.0f) : 0.0f;
    if (!isLinear) return c;
    const float nv = std::clamp((c - static_cast<float>(stfC0)) / std::max(1e-7f, 1.0f - static_cast<float>(stfC0)), 0.0f, 1.0f);
    return MtfFn(nv, static_cast<float>(stfM));
  };

  std::vector<float> l0(n), a0, b0;
  if (isColor) { a0.resize(n); b0.resize(n); }
  for (std::size_t i = 0; i < n; ++i) {
    if (isColor) {
      RgbToLab(toDisplay(patch.data[i]), toDisplay(patch.data[n + i]), toDisplay(patch.data[2 * n + i]),
               l0[i], a0[i], b0[i]);
    } else {
      const float Y = SrgbToLin(toDisplay(patch.data[i]));
      l0[i] = 116.0f * LabF(Y) - 16.0f;
    }
  }

  std::vector<float> tmp(n), l1(n), l2(n), l3(n), l4(n);
  B3Smooth2D(l0, tmp, l1, pw, ph, 1);
  B3Smooth2D(l1, tmp, l2, pw, ph, 3);

  std::vector<double> spVals;
  spVals.reserve(n / 4 + 1);
  for (std::size_t i = 0; i < n; i += 4) spVals.push_back(static_cast<double>(l0[i] - l2[i]));
  const double medSp = MedianVec(spVals);
  for (double& x : spVals) x = std::abs(x - medSp);
  const double sigSp = std::max(0.8, MedianVec(spVals) * 1.4826);
  const double cutSp = medSp + std::max(3.5, 4.0 * sigSp);

  std::vector<std::uint8_t> mask(n, 0), maskD(n, 0);
  std::vector<float> lClean = l0;
  for (std::size_t i = 0; i < n; ++i) {
    if (static_cast<double>(l0[i] - l2[i]) > cutSp || l0[i] > 88.0f) {
      mask[i] = 1;
      lClean[i] = l2[i];
    }
  }
  for (int y = 2; y < ph - 2; ++y) {
    for (int x = 2; x < pw - 2; ++x) {
      if (mask[static_cast<std::size_t>(y * pw + x)]) {
        for (int dy = -2; dy <= 2; ++dy)
          for (int dx = -2; dx <= 2; ++dx)
            maskD[static_cast<std::size_t>((y + dy) * pw + (x + dx))] = 1;
      }
    }
  }

  std::vector<float> cl1(n), cl2(n);
  B3Smooth2D(lClean, tmp, cl1, pw, ph, 1);
  B3Smooth2D(cl1, tmp, cl2, pw, ph, 3);
  B3Smooth2D(cl2, tmp, l3, pw, ph, 10);
  B3Smooth2D(l3, tmp, l4, pw, ph, 24);

  std::vector<float> a1, a2, a3, a4, b1, b2, b3, b4;
  if (isColor) {
    a1.resize(n); a2.resize(n); a3.resize(n); a4.resize(n);
    b1.resize(n); b2.resize(n); b3.resize(n); b4.resize(n);
    B3Smooth2D(a0, tmp, a1, pw, ph, 1); B3Smooth2D(a1, tmp, a2, pw, ph, 3);
    B3Smooth2D(b0, tmp, b1, pw, ph, 1); B3Smooth2D(b1, tmp, b2, pw, ph, 3);
    std::vector<float> aClean = a0, bClean = b0, ca1(n), ca2(n), cb1(n), cb2(n);
    for (std::size_t i = 0; i < n; ++i) {
      if (maskD[i]) { aClean[i] = a2[i]; bClean[i] = b2[i]; }
    }
    B3Smooth2D(aClean, tmp, ca1, pw, ph, 1); B3Smooth2D(ca1, tmp, ca2, pw, ph, 3);
    B3Smooth2D(ca2, tmp, a3, pw, ph, 10); B3Smooth2D(a3, tmp, a4, pw, ph, 24);
    B3Smooth2D(bClean, tmp, cb1, pw, ph, 1); B3Smooth2D(cb1, tmp, cb2, pw, ph, 3);
    B3Smooth2D(cb2, tmp, b3, pw, ph, 10); B3Smooth2D(b3, tmp, b4, pw, ph, 24);
  }

  struct Spec {
    const char* key; const char* scale; const char* label;
    const std::vector<float>* lHi; const std::vector<float>* lLo;
    const std::vector<float>* aHi; const std::vector<float>* aLo;
    const std::vector<float>* bHi; const std::vector<float>* bLo;
    int margin;
  };
  const std::array<Spec, 4> specs{{
    {"hf", "1-3px", "Fine grain", &l0, &l1, isColor ? &a0 : nullptr, isColor ? &a1 : nullptr, isColor ? &b0 : nullptr, isColor ? &b1 : nullptr, 4},
    {"shf", "4-12px", "Micro-texture", &l1, &l2, isColor ? &a1 : nullptr, isColor ? &a2 : nullptr, isColor ? &b1 : nullptr, isColor ? &b2 : nullptr, 8},
    {"mf", "16-48px", "Mid-scale mottle / dark-pits", &cl2, &l3, isColor ? &a2 : nullptr, isColor ? &a3 : nullptr, isColor ? &b2 : nullptr, isColor ? &b3 : nullptr, 22},
    {"lf", ">64px", "Large-scale gradient", &l3, &l4, isColor ? &a3 : nullptr, isColor ? &a4 : nullptr, isColor ? &b3 : nullptr, isColor ? &b4 : nullptr, 36},
  }};

  std::array<NoiseBandStats, 4> out{};
  for (std::size_t bi = 0; bi < 4; ++bi) {
    const auto& sp = specs[bi];
    const int mrg = std::min(std::min(pw, ph) / 4, sp.margin);
    std::vector<double> lSigned, lAbs, cAbs, negs;
    double sumL = 0.0;
    for (int py = mrg; py < ph - mrg; py += 2) {
      const int row = py * pw;
      for (int px = mrg; px < pw - mrg; px += 2) {
        const std::size_t idx = static_cast<std::size_t>(row + px);
        if (maskD[idx]) continue;
        const double dl = static_cast<double>((*sp.lHi)[idx] - (*sp.lLo)[idx]);
        lSigned.push_back(dl);
        sumL += dl;
        lAbs.push_back(std::abs(dl));
        if (dl < 0.0) negs.push_back(-dl);
        if (sp.aHi && sp.bHi) {
          const double da = static_cast<double>((*sp.aHi)[idx] - (*sp.aLo)[idx]);
          const double db = static_cast<double>((*sp.bHi)[idx] - (*sp.bLo)[idx]);
          cAbs.push_back(std::hypot(da, db));
        }
      }
    }
    NoiseBandStats st;
    st.key = sp.key; st.scale = sp.scale; st.label = sp.label;
    st.lumaDeltaE = MedianVec(lAbs) * 1.4826;
    st.chromaDeltaE = isColor ? (MedianVec(cAbs) * 1.4826) : 0.0;
    st.totalDeltaE = std::hypot(st.lumaDeltaE, st.chromaDeltaE);
    st.darkDipP90 = negs.size() >= 16 ? PercentileVec(negs, 0.90) : 0.0;
    if (lSigned.size() >= 16) {
      const double meanL = sumL / static_cast<double>(lSigned.size());
      double m2 = 0.0, m3 = 0.0;
      std::size_t deepNeg = 0;
      const double pitThresh = -std::max(0.4, 2.0 * st.lumaDeltaE);
      for (double v : lSigned) {
        const double d = v - meanL;
        m2 += d * d;
        m3 += d * d * d;
        if (v < pitThresh) ++deepNeg;
      }
      const double stdL = std::sqrt(m2 / static_cast<double>(lSigned.size()));
      if (stdL > 1e-6) st.skewness = (m3 / static_cast<double>(lSigned.size())) / (stdL * stdL * stdL);
      st.darkPitFractionPct = 100.0 * static_cast<double>(deepNeg) / static_cast<double>(lSigned.size());
    }
    out[bi] = st;
  }
  return out;
}

inline std::string ComputeNoiseSpectrumJson(
    const PlanarFloatImage& patch,
    std::string_view viewId,
    std::array<int, 4> sampleRect,
    std::string_view regionSource,
    bool isLinear,
    double stfC0,
    double stfM,
    const PlanarFloatImage* baselinePatch = nullptr,
    std::string_view baselineViewId = "") {
  const bool isColor = patch.channels >= 3;
  const auto bands = AnalyzeNoisePatch(patch, isLinear, stfC0, stfM);

  const double hfL = bands[0].lumaDeltaE;
  const double mfL = bands[2].lumaDeltaE;
  const double mfC = bands[2].chromaDeltaE;
  const double mfToHf = mfL / std::max(0.15, hfL);
  const double chromaToLumaMf = mfC / std::max(0.15, mfL);
  bool overSmoothed = hfL < 0.35 && (mfL > 0.75 || bands[1].lumaDeltaE > 0.6);
  const bool darkPitRisk = (mfL > 1.35 && mfToHf > 1.15) || bands[2].darkDipP90 > 2.8;
  const bool chromaBlotchRisk = isColor && mfC > 1.4 && chromaToLumaMf > 1.1;

  std::vector<std::string> warnings;
  std::string retJson;
  bool overSmoothByRet = false;

  if (baselinePatch != nullptr && !baselinePatch->empty()) {
    const auto baseBands = AnalyzeNoisePatch(*baselinePatch, isLinear, stfC0, stfM);
    std::array<double, 4> lRet{}, cRet{}, dPct{};
    for (std::size_t i = 0; i < 4; ++i) {
      lRet[i] = bands[i].lumaDeltaE / std::max(0.05, baseBands[i].lumaDeltaE);
      cRet[i] = isColor ? (bands[i].chromaDeltaE / std::max(0.05, baseBands[i].chromaDeltaE)) : 1.0;
      dPct[i] = (lRet[i] - 1.0) * 100.0;
    }
    const double texDropPct = (1.0 - lRet[1]) * 100.0;
    const double hfRedPct = (1.0 - lRet[0]) * 100.0;
    overSmoothByRet = texDropPct > 35.0;
    if (overSmoothByRet) {
      overSmoothed = true;
      warnings.push_back("Over-smoothing alert: 4-12px micro-texture dropped by " + FmtNum(texDropPct, 1) +
                         "% (>35% threshold) relative to '" + std::string(baselineViewId) + "'");
    }
    std::ostringstream ro;
    ro << "{\"baselineViewId\":" << EscJson(baselineViewId)
       << ",\"hfNoiseReductionPct\":" << FmtNum(hfRedPct, 1)
       << ",\"textureDropPct\":" << FmtNum(texDropPct, 1)
       << ",\"midPitChangePct\":" << FmtNum(dPct[2], 1)
       << ",\"overSmoothingAlert\":" << (overSmoothByRet ? "true" : "false")
       << ",\"bands\":[";
    for (std::size_t i = 0; i < 4; ++i) {
      if (i > 0) ro << ',';
      ro << "{\"key\":" << EscJson(bands[i].key)
         << ",\"scale\":" << EscJson(bands[i].scale)
         << ",\"baselineLumaDeltaE\":" << FmtNum(baseBands[i].lumaDeltaE, 4)
         << ",\"candidateLumaDeltaE\":" << FmtNum(bands[i].lumaDeltaE, 4)
         << ",\"lumaRetentionRatio\":" << FmtNum(lRet[i], 3)
         << ",\"chromaRetentionRatio\":" << FmtNum(cRet[i], 3)
         << ",\"deltaPct\":" << FmtNum(dPct[i], 1) << '}';
    }
    ro << "]}";
    retJson = ro.str();
  }

  std::string verdict = "balanced";
  if (darkPitRisk) {
    verdict = "mottled-dark-pits";
    warnings.push_back("Elevated 16-48px mid-scale dark-pit/mottle energy (lumaDeltaE=" + FmtNum(mfL, 4) +
                       ", mf/hf=" + FmtNum(mfToHf, 3) + ", darkDipP90=" + FmtNum(bands[2].darkDipP90, 4) + ")");
  }
  if (overSmoothed) {
    if (verdict == "balanced") verdict = "over-smoothed";
    if (!overSmoothByRet) {
      warnings.push_back("Possible plastic/waxy over-smoothing: 1-3px grain (" + FmtNum(hfL, 4) +
                         ") suppressed far below mid-scale energy (" + FmtNum(mfL, 4) + ")");
    }
  }
  if (chromaBlotchRisk) {
    if (verdict == "balanced") verdict = "chroma-blotchy";
    warnings.push_back("Mid-scale 16-48px chrominance blotches detected (chromaDeltaE=" + FmtNum(mfC, 4) + ")");
  }
  if (verdict == "balanced" && hfL > 2.4) {
    verdict = "noisy";
    warnings.push_back("High 1-3px fine luminance noise (lumaDeltaE=" + FmtNum(hfL, 4) + ")");
  }

  std::ostringstream os;
  os << "{\"viewId\":" << EscJson(viewId)
     << ",\"precision\":\"float32_native\""
     << ",\"regionSource\":" << EscJson(regionSource)
     << ",\"sampleRect\":[" << sampleRect[0] << ',' << sampleRect[1] << ',' << sampleRect[2] << ',' << sampleRect[3] << ']'
     << ",\"isColor\":" << (isColor ? "true" : "false")
     << ",\"inputAssumedLinear\":" << (isLinear ? "true" : "false")
     << ",\"bands\":[";
  for (std::size_t i = 0; i < 4; ++i) {
    if (i > 0) os << ',';
    const auto& b = bands[i];
    os << "{\"key\":" << EscJson(b.key) << ",\"scale\":" << EscJson(b.scale)
       << ",\"label\":" << EscJson(b.label)
       << ",\"lumaDeltaE\":" << FmtNum(b.lumaDeltaE, 4)
       << ",\"chromaDeltaE\":" << FmtNum(b.chromaDeltaE, 4)
       << ",\"totalDeltaE\":" << FmtNum(b.totalDeltaE, 4)
       << ",\"darkDipP90\":" << FmtNum(b.darkDipP90, 4)
       << ",\"skewness\":" << FmtNum(b.skewness, 3)
       << ",\"darkPitFractionPct\":" << FmtNum(b.darkPitFractionPct, 2) << '}';
  }
  os << "],\"mfToHfRatio\":" << FmtNum(mfToHf, 3)
     << ",\"chromaToLumaMf\":" << FmtNum(chromaToLumaMf, 3)
     << ",\"darkPitRisk\":" << (darkPitRisk ? "true" : "false")
     << ",\"overSmoothedRisk\":" << (overSmoothed ? "true" : "false")
     << ",\"chromaBlotchRisk\":" << (chromaBlotchRisk ? "true" : "false")
     << ",\"verdict\":" << EscJson(verdict)
     << ",\"warnings\":[";
  for (std::size_t i = 0; i < warnings.size(); ++i) {
    if (i > 0) os << ',';
    os << EscJson(warnings[i]);
  }
  os << ']';
  if (!retJson.empty()) os << ",\"retention\":" << retJson;
  os << '}';
  return os.str();
}

// ---------------------------------------------------------------------------
// 2. Perceptual Colorimetry & 12-Sector Astro Hue Spectrum
// ---------------------------------------------------------------------------

struct ColorSectorOut {
  int index;
  const char* rangeDeg;
  const char* name;
  double pixelPct = 0.0;
  double medianSat = 0.0;
  double medianLum = 0.0;
};

struct ColorimetrySummary {
  int width = 0, height = 0;
  std::size_t samples = 0, signalSamples = 0;
  double signalThresholdLum = 0.0;
  double chromaticPctOfSignal = 0.0, achromaticPctOfSignal = 0.0;
  double highlightBleachPct = 0.0;
  double muddyChromaIndexPct = 0.0;
  bool hasWashoutRatio = false;
  double highlightWashoutRatio = 1.0;
  double hueDiscontinuityPct = 0.0;
  double p95HueStepDeg = 0.0;
  double overallMedianSat = 0.0, overallMedianLum = 0.0;
  std::array<ColorSectorOut, 12> sectors{};
  struct LBucket { const char* rangeL; double pixelPct; double medianC; double medianSat; };
  std::array<LBucket, 6> chromaByLuminance{};
  std::vector<std::string> dominantHues, emptyHues, warnings;
};

inline ColorimetrySummary AnalyzeColorimetryGrid(
    const PlanarFloatImage& grid, bool includeBackground) {
  static constexpr const char* kRanges[12] = {
    "0-30","30-60","60-90","90-120","120-150","150-180",
    "180-210","210-240","240-270","270-300","300-330","330-360"
  };
  static constexpr const char* kNames[12] = {
    "Red / Ha","Orange / Gold","Amber / Yellow","Yellow-Green","Green","Emerald / Teal",
    "Cyan / OIII","Azure / Blue","Indigo","Violet / Purple","Magenta","Crimson-Rose"
  };
  static constexpr const char* kLRanges[6] = {"0-15","15-30","30-50","50-70","70-85","85-100"};
  static constexpr double kLLo[6] = {0, 15, 30, 50, 70, 85};
  static constexpr double kLHi[6] = {15, 30, 50, 70, 85, 101};

  ColorimetrySummary out;
  out.width = grid.width;
  out.height = grid.height;
  const int gw = grid.width, gh = grid.height;
  const std::size_t n = static_cast<std::size_t>(gw) * static_cast<std::size_t>(gh);
  out.samples = n;
  const float* rp = grid.data.data();
  const float* gp = grid.data.data() + n;
  const float* bp = grid.data.data() + 2 * n;

  std::vector<float> lums(n);
  std::vector<double> lumSample;
  lumSample.reserve(n / 2 + 1);
  for (std::size_t i = 0; i < n; ++i) {
    const float r = std::clamp(rp[i], 0.0f, 1.0f);
    const float g = std::clamp(gp[i], 0.0f, 1.0f);
    const float b = std::clamp(bp[i], 0.0f, 1.0f);
    const float lm = 0.2126f * r + 0.7152f * g + 0.0722f * b;
    lums[i] = lm;
    if ((i & 1u) == 0u) lumSample.push_back(static_cast<double>(lm));
  }
  const double bgMed = MedianVec(lumSample);
  for (double& x : lumSample) x = std::abs(x - bgMed);
  const double bgMad = MedianVec(lumSample) * 1.4826;
  const double sigCut = includeBackground ? 0.0 : std::min(0.45, bgMed + std::max(1.2 * bgMad, 0.025));
  out.signalThresholdLum = sigCut;

  std::array<std::vector<double>, 12> secSats, secLums;
  std::array<std::size_t, 12> secCounts{};
  std::array<std::vector<double>, 6> lbC, lbS;
  std::array<std::size_t, 6> lbCounts{};
  std::vector<float> hueGrid(n, 0.0f);
  std::vector<std::uint8_t> chromFlag(n, 0);
  std::vector<double> allSats, allLums;

  std::size_t sigTotal = 0, chromTotal = 0, achromTotal = 0;
  std::size_t hiTotal = 0, hiBleach = 0, mdTotal = 0, muddyCnt = 0;

  for (std::size_t i = 0; i < n; ++i) {
    if (static_cast<double>(lums[i]) < sigCut) continue;
    ++sigTotal;
    const float r = std::clamp(rp[i], 0.0f, 1.0f);
    const float g = std::clamp(gp[i], 0.0f, 1.0f);
    const float b = std::clamp(bp[i], 0.0f, 1.0f);
    float h = 0.0f, s = 0.0f, l = 0.0f;
    RgbToHsl(r, g, b, h, s, l);
    float Ls = 0.0f, as = 0.0f, bs = 0.0f;
    RgbToLab(r, g, b, Ls, as, bs);
    const double Cstar = std::hypot(static_cast<double>(as), static_cast<double>(bs));
    allSats.push_back(s);
    allLums.push_back(l);

    for (std::size_t bi = 0; bi < 6; ++bi) {
      if (Ls >= kLLo[bi] && Ls < kLHi[bi]) {
        ++lbCounts[bi];
        lbC[bi].push_back(Cstar);
        lbS[bi].push_back(s);
        break;
      }
    }
    if (Ls >= 15.0f && Ls <= 45.0f) {
      ++mdTotal;
      if (h >= 25.0f && h <= 155.0f && s >= 0.06f && s <= 0.42f && Cstar < 28.0) ++muddyCnt;
    }
    if (l >= 0.78f) {
      ++hiTotal;
      if (s < 0.12f) ++hiBleach;
    }
    if (s >= 0.15f && l >= 0.10f && l <= 0.90f) {
      hueGrid[i] = h;
      chromFlag[i] = 1;
    }
    if (s < 0.10f) { ++achromTotal; continue; }
    ++chromTotal;
    const std::size_t bin = std::min<std::size_t>(11, static_cast<std::size_t>(h / 30.0f));
    ++secCounts[bin];
    secSats[bin].push_back(s);
    secLums[bin].push_back(l);
  }

  std::size_t edgePairs = 0, cliffPairs = 0;
  std::vector<double> hueSteps;
  for (int gy = 0; gy < gh; ++gy) {
    const std::size_t row = static_cast<std::size_t>(gy) * static_cast<std::size_t>(gw);
    for (int gx = 0; gx < gw; ++gx) {
      const std::size_t i0 = row + static_cast<std::size_t>(gx);
      if (!chromFlag[i0]) continue;
      const float h0 = hueGrid[i0];
      if (gx + 1 < gw && chromFlag[i0 + 1]) {
        float dh = std::abs(hueGrid[i0 + 1] - h0);
        if (dh > 180.0f) dh = 360.0f - dh;
        ++edgePairs;
        if (dh > 35.0f) ++cliffPairs;
        if ((edgePairs & 1u) == 0u) hueSteps.push_back(dh);
      }
      if (gy + 1 < gh && chromFlag[i0 + static_cast<std::size_t>(gw)]) {
        float dh = std::abs(hueGrid[i0 + static_cast<std::size_t>(gw)] - h0);
        if (dh > 180.0f) dh = 360.0f - dh;
        ++edgePairs;
        if (dh > 35.0f) ++cliffPairs;
        if ((edgePairs & 1u) == 0u) hueSteps.push_back(dh);
      }
    }
  }

  out.signalSamples = sigTotal;
  out.chromaticPctOfSignal = sigTotal > 0 ? 100.0 * static_cast<double>(chromTotal) / static_cast<double>(sigTotal) : 0.0;
  out.achromaticPctOfSignal = sigTotal > 0 ? 100.0 * static_cast<double>(achromTotal) / static_cast<double>(sigTotal) : 0.0;
  out.highlightBleachPct = hiTotal > 0 ? 100.0 * static_cast<double>(hiBleach) / static_cast<double>(hiTotal) : 0.0;
  out.muddyChromaIndexPct = mdTotal > 0 ? 100.0 * static_cast<double>(muddyCnt) / static_cast<double>(mdTotal) : 0.0;
  out.hueDiscontinuityPct = edgePairs > 0 ? 100.0 * static_cast<double>(cliffPairs) / static_cast<double>(edgePairs) : 0.0;
  out.p95HueStepDeg = hueSteps.size() >= 16 ? PercentileVec(hueSteps, 0.95) : 0.0;
  out.overallMedianSat = MedianVec(allSats);
  out.overallMedianLum = MedianVec(allLums);

  for (std::size_t k = 0; k < 12; ++k) {
    ColorSectorOut sc;
    sc.index = static_cast<int>(k);
    sc.rangeDeg = kRanges[k];
    sc.name = kNames[k];
    sc.pixelPct = chromTotal > 0 ? 100.0 * static_cast<double>(secCounts[k]) / static_cast<double>(chromTotal) : 0.0;
    sc.medianSat = MedianVec(secSats[k]);
    sc.medianLum = MedianVec(secLums[k]);
    if (sc.pixelPct < 0.5) out.emptyHues.push_back(std::string(sc.name) + " (" + sc.rangeDeg + " deg)");
    out.sectors[k] = sc;
  }
  for (std::size_t bi = 0; bi < 6; ++bi) {
    out.chromaByLuminance[bi] = {
      kLRanges[bi],
      sigTotal > 0 ? 100.0 * static_cast<double>(lbCounts[bi]) / static_cast<double>(sigTotal) : 0.0,
      MedianVec(lbC[bi]),
      MedianVec(lbS[bi]),
    };
  }
  const double midC = std::max(out.chromaByLuminance[2].medianC, out.chromaByLuminance[3].medianC);
  const auto* hiB = out.chromaByLuminance[4].pixelPct >= 0.5 ? &out.chromaByLuminance[4]
                  : (out.chromaByLuminance[5].pixelPct >= 0.5 ? &out.chromaByLuminance[5] : nullptr);
  if (hiB != nullptr && midC >= 6.0) {
    out.hasWashoutRatio = true;
    out.highlightWashoutRatio = hiB->medianC / midC;
  }

  auto sortedDom = out.sectors;
  std::sort(sortedDom.begin(), sortedDom.end(), [](const ColorSectorOut& a, const ColorSectorOut& b) {
    return a.pixelPct > b.pixelPct;
  });
  for (std::size_t i = 0; i < 3; ++i) {
    if (sortedDom[i].pixelPct >= 1.0) {
      out.dominantHues.push_back(std::string(sortedDom[i].name) + " (" + FmtNum(sortedDom[i].pixelPct, 2) + "%)");
    }
  }
  if (out.muddyChromaIndexPct > 18.0) {
    out.warnings.push_back("Elevated Muddy-Chroma Index (" + FmtNum(out.muddyChromaIndexPct, 2) +
                           "% of mid-dark L* 15-45 pixels sit in murky low-purity yellow-brown/olive)");
  }
  if (out.hasWashoutRatio && out.highlightWashoutRatio < 0.55 && hiB != nullptr) {
    out.warnings.push_back("Highlight chroma washout: bright ridges (L* " + std::string(hiB->rangeL) +
                           ") retain only " + FmtNum(out.highlightWashoutRatio * 100.0, 0) + "% of midtone C*");
  }
  if (out.hueDiscontinuityPct > 8.0) {
    out.warnings.push_back("Hue discontinuity/banding detected (" + FmtNum(out.hueDiscontinuityPct, 2) +
                           "% of chromatic edges jump >35 deg; p95 step=" + FmtNum(out.p95HueStepDeg, 2) + " deg)");
  }
  return out;
}

inline std::string ComputeColorSpectrumJson(
    const PlanarFloatImage& grid,
    std::string_view viewId,
    std::array<int, 4> rect,
    bool includeBackground,
    const PlanarFloatImage* refGrid = nullptr,
    std::string_view refPath = "",
    int refOrigW = 0,
    int refOrigH = 0) {
  const auto p = AnalyzeColorimetryGrid(grid, includeBackground);
  std::ostringstream os;
  os << "{\"viewId\":" << EscJson(viewId)
     << ",\"precision\":\"float32_native\""
     << ",\"rect\":[" << rect[0] << ',' << rect[1] << ',' << rect[2] << ',' << rect[3] << ']'
     << ",\"samples\":" << p.samples
     << ",\"signalSamples\":" << p.signalSamples
     << ",\"signalThresholdLum\":" << FmtNum(p.signalThresholdLum, 4)
     << ",\"chromaticPctOfSignal\":" << FmtNum(p.chromaticPctOfSignal, 2)
     << ",\"achromaticPctOfSignal\":" << FmtNum(p.achromaticPctOfSignal, 2)
     << ",\"highlightBleachPct\":" << FmtNum(p.highlightBleachPct, 2)
     << ",\"muddyChromaIndexPct\":" << FmtNum(p.muddyChromaIndexPct, 2)
     << ",\"highlightWashoutRatio\":" << (p.hasWashoutRatio ? FmtNum(p.highlightWashoutRatio, 3) : "null")
     << ",\"hueDiscontinuityPct\":" << FmtNum(p.hueDiscontinuityPct, 2)
     << ",\"p95HueStepDeg\":" << FmtNum(p.p95HueStepDeg, 2)
     << ",\"overallMedianSat\":" << FmtNum(p.overallMedianSat, 3)
     << ",\"overallMedianLum\":" << FmtNum(p.overallMedianLum, 3)
     << ",\"dominantHues\":[";
  for (std::size_t i = 0; i < p.dominantHues.size(); ++i) { if (i) os << ','; os << EscJson(p.dominantHues[i]); }
  os << "],\"emptyHues\":[";
  for (std::size_t i = 0; i < p.emptyHues.size(); ++i) { if (i) os << ','; os << EscJson(p.emptyHues[i]); }
  os << "],\"chromaByLuminance\":[";
  for (std::size_t i = 0; i < 6; ++i) {
    if (i) os << ',';
    const auto& lb = p.chromaByLuminance[i];
    os << "{\"rangeL\":" << EscJson(lb.rangeL) << ",\"pixelPct\":" << FmtNum(lb.pixelPct, 2)
       << ",\"medianC\":" << FmtNum(lb.medianC, 2) << ",\"medianSat\":" << FmtNum(lb.medianSat, 3) << '}';
  }
  os << "],\"warnings\":[";
  for (std::size_t i = 0; i < p.warnings.size(); ++i) { if (i) os << ','; os << EscJson(p.warnings[i]); }
  os << "],\"sectors\":[";
  for (std::size_t k = 0; k < 12; ++k) {
    if (k) os << ',';
    const auto& s = p.sectors[k];
    os << "{\"index\":" << s.index << ",\"rangeDeg\":" << EscJson(s.rangeDeg) << ",\"name\":" << EscJson(s.name)
       << ",\"pixelPct\":" << FmtNum(s.pixelPct, 2) << ",\"medianSat\":" << FmtNum(s.medianSat, 3)
       << ",\"medianLum\":" << FmtNum(s.medianLum, 3) << '}';
  }
  os << ']';

  if (refGrid != nullptr && !refGrid->empty()) {
    const auto r = AnalyzeColorimetryGrid(*refGrid, includeBackground);
    struct DiffSec { const char* rangeDeg; const char* name; double vp, rp, dp, vs, rs, ds, vl, rl, dl; };
    std::array<DiffSec, 12> dsecs{};
    double l1 = 0.0;
    for (std::size_t k = 0; k < 12; ++k) {
      const auto& a = p.sectors[k];
      const auto& b = r.sectors[k];
      const double dp = a.pixelPct - b.pixelPct;
      l1 += std::abs(dp);
      dsecs[k] = {a.rangeDeg, a.name, a.pixelPct, b.pixelPct, dp, a.medianSat, b.medianSat, a.medianSat - b.medianSat,
                  a.medianLum, b.medianLum, a.medianLum - b.medianLum};
    }
    auto byMiss = dsecs;
    std::sort(byMiss.begin(), byMiss.end(), [](const DiffSec& a, const DiffSec& b) { return a.dp < b.dp; });
    auto byExc = dsecs;
    std::sort(byExc.begin(), byExc.end(), [](const DiffSec& a, const DiffSec& b) { return a.dp > b.dp; });
    std::vector<std::string> missList, excList;
    for (std::size_t i = 0; i < 3; ++i) {
      if (byMiss[i].dp <= -2.0) missList.push_back(std::string(byMiss[i].name) + " (" + FmtNum(byMiss[i].dp, 2) + "%)");
      if (byExc[i].dp >= 2.0) excList.push_back(std::string(byExc[i].name) + " (+" + FmtNum(byExc[i].dp, 2) + "%)");
    }
    os << ",\"reference\":{\"path\":" << EscJson(refPath)
       << ",\"width\":" << (refOrigW > 0 ? refOrigW : r.width)
       << ",\"height\":" << (refOrigH > 0 ? refOrigH : r.height)
       << ",\"overallMedianSat\":" << FmtNum(r.overallMedianSat, 3)
       << ",\"overallMedianLum\":" << FmtNum(r.overallMedianLum, 3)
       << ",\"muddyChromaIndexPct\":" << FmtNum(r.muddyChromaIndexPct, 2)
       << ",\"dominantHues\":[";
    for (std::size_t i = 0; i < r.dominantHues.size(); ++i) { if (i) os << ','; os << EscJson(r.dominantHues[i]); }
    os << "]},\"diff\":{\"l1DistancePct\":" << FmtNum(l1, 2)
       << ",\"saturationDelta\":" << FmtNum(p.overallMedianSat - r.overallMedianSat, 3)
       << ",\"luminanceDelta\":" << FmtNum(p.overallMedianLum - r.overallMedianLum, 3)
       << ",\"muddyDeltaPct\":" << FmtNum(p.muddyChromaIndexPct - r.muddyChromaIndexPct, 2)
       << ",\"topMissingHues\":[";
    for (std::size_t i = 0; i < missList.size(); ++i) { if (i) os << ','; os << EscJson(missList[i]); }
    os << "],\"topExcessHues\":[";
    for (std::size_t i = 0; i < excList.size(); ++i) { if (i) os << ','; os << EscJson(excList[i]); }
    os << "],\"sectors\":[";
    for (std::size_t k = 0; k < 12; ++k) {
      if (k) os << ',';
      const auto& d = dsecs[k];
      os << "{\"rangeDeg\":" << EscJson(d.rangeDeg) << ",\"name\":" << EscJson(d.name)
         << ",\"viewPct\":" << FmtNum(d.vp, 2) << ",\"refPct\":" << FmtNum(d.rp, 2) << ",\"deltaPct\":" << FmtNum(d.dp, 2)
         << ",\"viewSat\":" << FmtNum(d.vs, 3) << ",\"refSat\":" << FmtNum(d.rs, 3) << ",\"deltaSat\":" << FmtNum(d.ds, 3)
         << ",\"viewLum\":" << FmtNum(d.vl, 3) << ",\"refLum\":" << FmtNum(d.rl, 3) << ",\"deltaLum\":" << FmtNum(d.dl, 3) << '}';
    }
    os << "]}";
  }
  os << '}';
  return os.str();
}

// ---------------------------------------------------------------------------
// 3. Pairwise Diff & Fidelity Audit (diff_audit: SNR gain vs SSIM, Dark Ringing, Ha Truth Corr)
// ---------------------------------------------------------------------------

inline void ComputeSobelMag(const std::vector<float>& L, std::vector<float>& grad, int w, int h) {
  grad.assign(static_cast<std::size_t>(w) * static_cast<std::size_t>(h), 0.0f);
  for (int y = 1; y < h - 1; ++y) {
    for (int x = 1; x < w - 1; ++x) {
      const auto a = [&](int dx, int dy) {
        return L[static_cast<std::size_t>((y + dy) * w + (x + dx))];
      };
      const float gx = -a(-1,-1) + a(1,-1) - 2.0f*a(-1,0) + 2.0f*a(1,0) - a(-1,1) + a(1,1);
      const float gy = -a(-1,-1) - 2.0f*a(0,-1) - a(1,-1) + a(-1,1) + 2.0f*a(0,1) + a(1,1);
      grad[static_cast<std::size_t>(y * w + x)] = 0.25f * std::hypot(gx, gy);
    }
  }
}

inline double PearsonCorr(const std::vector<double>& x, const std::vector<double>& y) {
  if (x.size() < 16 || x.size() != y.size()) return 0.0;
  double mx = 0.0, my = 0.0;
  const double invN = 1.0 / static_cast<double>(x.size());
  for (std::size_t i = 0; i < x.size(); ++i) { mx += x[i]; my += y[i]; }
  mx *= invN; my *= invN;
  double num = 0.0, dx2 = 0.0, dy2 = 0.0;
  for (std::size_t i = 0; i < x.size(); ++i) {
    const double dx = x[i] - mx, dy = y[i] - my;
    num += dx * dy;
    dx2 += dx * dx;
    dy2 += dy * dy;
  }
  const double den = std::sqrt(dx2 * dy2);
  return den > 1e-12 ? std::clamp(num / den, -1.0, 1.0) : 0.0;
}

inline std::string ComputeDiffAuditJson(
    const PlanarFloatImage& baseImg,
    const PlanarFloatImage& candImg,
    std::string_view baseId,
    std::string_view candId,
    std::array<int, 4> rect,
    const PlanarFloatImage* truthImg = nullptr,
    std::string_view truthId = "") {
  const int w = baseImg.width, h = baseImg.height;
  const std::size_t n = static_cast<std::size_t>(w) * static_cast<std::size_t>(h);
  const auto Lb = ExtractLuminancePlane(baseImg);
  const auto Lc = ExtractLuminancePlane(candImg);

  // Estimate baseline sky median & MAD
  std::vector<double> lumSample;
  lumSample.reserve(n / 2 + 1);
  for (std::size_t i = 0; i < n; i += 2) lumSample.push_back(Lb[i]);
  const double bgMed = MedianVec(lumSample);
  for (double& x : lumSample) x = std::abs(x - bgMed);
  const double bgMad = std::max(1e-6, MedianVec(lumSample) * 1.4826);
  const double bgCut = bgMed + 1.5 * bgMad;
  const double nebCut = bgMed + 2.5 * bgMad;

  // High-frequency noise residual (L - B3Smooth(step=1)) in background region
  std::vector<float> tmp(n), bSm(n), cSm(n);
  B3Smooth2D(Lb, tmp, bSm, w, h, 1);
  B3Smooth2D(Lc, tmp, cSm, w, h, 1);

  std::vector<double> bgHfBase, bgHfCand;
  std::size_t bgCount = 0, nebCount = 0;
  for (int y = 2; y < h - 2; ++y) {
    for (int x = 2; x < w - 2; ++x) {
      const std::size_t i = static_cast<std::size_t>(y * w + x);
      if (Lb[i] <= bgCut) {
        ++bgCount;
        bgHfBase.push_back(std::abs(static_cast<double>(Lb[i] - bSm[i])));
        bgHfCand.push_back(std::abs(static_cast<double>(Lc[i] - cSm[i])));
      } else if (Lb[i] >= nebCut && Lb[i] < 0.95f) {
        ++nebCount;
      }
    }
  }
  const double hfBaseNoise = MedianVec(bgHfBase) * 1.4826;
  const double hfCandNoise = MedianVec(bgHfCand) * 1.4826;
  const double bgSnrGainDb = (hfBaseNoise > 1e-7)
      ? 20.0 * std::log10(hfBaseNoise / std::max(1e-7, hfCandNoise))
      : 0.0;

  // Nebula 8x8 tile SSIM + Sobel gradient retention
  std::vector<float> gBase, gCand;
  ComputeSobelMag(Lb, gBase, w, h);
  ComputeSobelMag(Lc, gCand, w, h);

  std::vector<double> nebGradB, nebGradC;
  for (int y = 2; y < h - 2; ++y) {
    for (int x = 2; x < w - 2; ++x) {
      const std::size_t i = static_cast<std::size_t>(y * w + x);
      const bool isNeb = (nebCount > 64) ? (Lb[i] >= nebCut && Lb[i] < 0.95f) : (Lb[i] < 0.95f);
      if (isNeb) {
        nebGradB.push_back(gBase[i]);
        nebGradC.push_back(gCand[i]);
      }
    }
  }
  const double medGb = MedianVec(nebGradB);
  const double medGc = MedianVec(nebGradC);
  const double nebGradRetention = medGb > 1e-7 ? (medGc / medGb) : 1.0;

  // Local 8x8 luminance SSIM across signal tiles
  constexpr double C1 = 0.01 * 0.01;
  constexpr double C2 = 0.03 * 0.03;
  double ssimSum = 0.0;
  std::size_t ssimTiles = 0;
  for (int ty = 0; ty + 8 <= h; ty += 8) {
    for (int tx = 0; tx + 8 <= w; tx += 8) {
      double mb = 0.0, mc = 0.0;
      std::size_t nebInTile = 0;
      for (int dy = 0; dy < 8; ++dy) {
        for (int dx = 0; dx < 8; ++dx) {
          const std::size_t idx = static_cast<std::size_t>((ty + dy) * w + (tx + dx));
          mb += Lb[idx];
          mc += Lc[idx];
          if (Lb[idx] >= nebCut) ++nebInTile;
        }
      }
      if (nebCount > 64 && nebInTile < 12) continue;
      mb /= 64.0; mc /= 64.0;
      double vb = 0.0, vc = 0.0, cov = 0.0;
      for (int dy = 0; dy < 8; ++dy) {
        for (int dx = 0; dx < 8; ++dx) {
          const std::size_t idx = static_cast<std::size_t>((ty + dy) * w + (tx + dx));
          const double db = Lb[idx] - mb, dc = Lc[idx] - mc;
          vb += db * db; vc += dc * dc; cov += db * dc;
        }
      }
      vb /= 63.0; vc /= 63.0; cov /= 63.0;
      const double ssim = ((2.0 * mb * mc + C1) * (2.0 * cov + C2)) /
                          ((mb * mb + mc * mc + C1) * (vb + vc + C2));
      if (std::isfinite(ssim)) { ssimSum += ssim; ++ssimTiles; }
    }
  }
  const double nebSsim = ssimTiles > 0 ? std::clamp(ssimSum / static_cast<double>(ssimTiles), 0.0, 1.0) : 1.0;

  // Dark Ringing Index: 2-5px outer halo around strong bright edges / stars
  std::vector<double> gAll;
  gAll.reserve(n / 4 + 1);
  for (std::size_t i = 0; i < n; i += 4) gAll.push_back(gBase[i]);
  const double edgeThresh = std::max(0.015, PercentileVec(gAll, 0.97));
  const double dipThresh = -std::max(0.008, 1.8 * bgMad);

  std::vector<double> haloDiffs;
  std::size_t haloTotal = 0, haloNegDip = 0;
  for (int y = 6; y < h - 6; ++y) {
    for (int x = 6; x < w - 6; ++x) {
      const std::size_t i = static_cast<std::size_t>(y * w + x);
      if (gBase[i] < edgeThresh) continue;
      // Sample 8 compass points at radius 3px and 4px on the darker side of the edge
      static constexpr int kDx[8] = {3, -3, 0, 0, 3, -3, 3, -3};
      static constexpr int kDy[8] = {0, 0, 3, -3, 3, 3, -3, -3};
      for (int k = 0; k < 8; ++k) {
        const std::size_t j = static_cast<std::size_t>((y + kDy[k]) * w + (x + kDx[k]));
        if (Lb[j] >= Lb[i] - 0.01f) continue; // only dark-side outer ring
        const double d = static_cast<double>(Lc[j] - Lb[j]);
        ++haloTotal;
        if (d < dipThresh) ++haloNegDip;
        if (d < 0.0) haloDiffs.push_back(-d);
      }
    }
  }
  const double negTroughPct = haloTotal > 0 ? 100.0 * static_cast<double>(haloNegDip) / static_cast<double>(haloTotal) : 0.0;
  const double p90Dip = haloDiffs.size() >= 16 ? PercentileVec(haloDiffs, 0.90) : 0.0;
  const char* ringingRisk = (negTroughPct > 18.0 || p90Dip > std::max(0.035, 5.0 * bgMad)) ? "high"
                          : (negTroughPct > 8.0 || p90Dip > std::max(0.018, 3.0 * bgMad)) ? "moderate" : "low";

  // Optional cross-channel texture authenticity vs high-SNR truth (e.g. Ha)
  bool hasTruth = false;
  double baseTruthCorr = 0.0, candTruthCorr = 0.0, addedTruthCorr = 0.0;
  bool hallucinationRisk = false;
  if (truthImg != nullptr && !truthImg->empty() && truthImg->width == w && truthImg->height == h) {
    hasTruth = true;
    const auto Lt = ExtractLuminancePlane(*truthImg);
    std::vector<float> gTruth, Ldiff(n), gDiff;
    for (std::size_t i = 0; i < n; ++i) Ldiff[i] = Lc[i] - Lb[i];
    ComputeSobelMag(Lt, gTruth, w, h);
    ComputeSobelMag(Ldiff, gDiff, w, h);

    std::vector<double> vb, vc, vt, vd;
    const int step = std::max(1, static_cast<int>(std::sqrt(static_cast<double>(n) / 40000.0)));
    for (int y = 2; y < h - 2; y += step) {
      for (int x = 2; x < w - 2; x += step) {
        const std::size_t i = static_cast<std::size_t>(y * w + x);
        if (nebCount > 64 && (Lb[i] < nebCut || Lb[i] >= 0.95f)) continue;
        vb.push_back(gBase[i]);
        vc.push_back(gCand[i]);
        vt.push_back(gTruth[i]);
        vd.push_back(gDiff[i]);
      }
    }
    baseTruthCorr = PearsonCorr(vb, vt);
    candTruthCorr = PearsonCorr(vc, vt);
    addedTruthCorr = PearsonCorr(vd, vt);
    hallucinationRisk = (nebGradRetention > 1.15 && (addedTruthCorr < 0.12 || candTruthCorr < baseTruthCorr - 0.08));
  }

  // Composite Pareto score [0..100]
  double score = 50.0 + std::clamp(bgSnrGainDb * 4.5, -20.0, 30.0);
  if (nebSsim < 0.92) score -= (0.92 - nebSsim) * 180.0;
  if (nebGradRetention < 0.65) score -= (0.65 - nebGradRetention) * 90.0;
  if (std::string_view(ringingRisk) == "high") score -= 28.0;
  else if (std::string_view(ringingRisk) == "moderate") score -= 12.0;
  if (hallucinationRisk) score -= 25.0;
  score = std::clamp(score, 0.0, 100.0);

  std::vector<std::string> warnings;
  std::string verdict = "improved";
  if (hallucinationRisk) {
    verdict = "hallucinated-detail";
    warnings.push_back("Sharpened detail has weak correlation with truth channel '" + std::string(truthId) +
                       "' (addedDetailTruthCorr=" + FmtNum(addedTruthCorr, 3) + ", gradRetention=" + FmtNum(nebGradRetention, 2) + ")");
  } else if (std::string_view(ringingRisk) == "high") {
    verdict = "ringing-degraded";
    warnings.push_back("Dark ringing moats detected around bright edges (" + FmtNum(negTroughPct, 1) + "% dark-side trough rate, p90Dip=" + FmtNum(p90Dip, 4) + ")");
  } else if (nebGradRetention < 0.65 || nebSsim < 0.85) {
    verdict = "over-smoothed";
    warnings.push_back("Nebula texture fidelity degraded (SSIM=" + FmtNum(nebSsim, 3) + ", gradRetention=" + FmtNum(nebGradRetention, 3) + ")");
  } else if (bgSnrGainDb < 0.3 && std::abs(nebGradRetention - 1.0) < 0.03) {
    verdict = "neutral";
  }

  std::ostringstream os;
  os << "{\"viewId\":" << EscJson(candId)
     << ",\"baselineViewId\":" << EscJson(baseId)
     << ",\"precision\":\"float32_native\""
     << ",\"rect\":[" << rect[0] << ',' << rect[1] << ',' << rect[2] << ',' << rect[3] << ']'
     << ",\"analysisSize\":[" << w << ',' << h << ']'
     << ",\"bgPixelCount\":" << bgCount
     << ",\"nebulaPixelCount\":" << nebCount
     << ",\"bgHfNoiseBase\":" << FmtNum(hfBaseNoise, 6)
     << ",\"bgHfNoiseCand\":" << FmtNum(hfCandNoise, 6)
     << ",\"bgSnrGainDb\":" << FmtNum(bgSnrGainDb, 2)
     << ",\"nebulaSsim\":" << FmtNum(nebSsim, 4)
     << ",\"nebulaGradRetention\":" << FmtNum(nebGradRetention, 3)
     << ",\"paretoScore\":" << FmtNum(score, 1)
     << ",\"darkRinging\":{\"sampledEdgeHaloPx\":" << haloTotal
     << ",\"negativeTroughFractionPct\":" << FmtNum(negTroughPct, 2)
     << ",\"p90NegativeDip\":" << FmtNum(p90Dip, 5)
     << ",\"ringingRisk\":" << EscJson(ringingRisk) << '}';
  if (hasTruth) {
    os << ",\"truthCorrelation\":{\"truthViewId\":" << EscJson(truthId)
       << ",\"baseCorr\":" << FmtNum(baseTruthCorr, 4)
       << ",\"candCorr\":" << FmtNum(candTruthCorr, 4)
       << ",\"corrDelta\":" << FmtNum(candTruthCorr - baseTruthCorr, 4)
       << ",\"addedDetailTruthCorr\":" << FmtNum(addedTruthCorr, 4)
       << ",\"hallucinationRisk\":" << (hallucinationRisk ? "true" : "false") << '}';
  }
  os << ",\"verdict\":" << EscJson(verdict)
     << ",\"warnings\":[";
  for (std::size_t i = 0; i < warnings.size(); ++i) { if (i) os << ','; os << EscJson(warnings[i]); }
  os << "]}";
  return os.str();
}

// ---------------------------------------------------------------------------
// 4. Robust Channel Linear Regression (channel_regression: PCS continuum subtraction & HDR scale)
// ---------------------------------------------------------------------------

inline std::string ComputeChannelRegressionJson(
    const std::vector<double>& xAll,
    const std::vector<double>& yAll,
    std::string_view targetId,
    std::string_view refId,
    std::string_view mode,
    std::array<int, 4> rect) {
  const bool isPcs = (mode == "pcs_continuum");
  const double xMed = MedianVec(xAll);
  const double yMed = MedianVec(yAll);
  std::vector<double> dx(xAll.size()), dy(yAll.size());
  for (std::size_t i = 0; i < xAll.size(); ++i) {
    dx[i] = std::abs(xAll[i] - xMed);
    dy[i] = std::abs(yAll[i] - yMed);
  }
  const double madX = std::max(1e-7, MedianVec(dx) * 1.4826);
  const double madY = std::max(1e-7, MedianVec(dy) * 1.4826);

  // Select clean non-saturated linear overlap pairs
  std::vector<double> xs, ys;
  xs.reserve(xAll.size() / 2);
  ys.reserve(yAll.size() / 2);
  const double loX = isPcs ? (xMed + 1.5 * madX) : (xMed + 2.5 * madX);
  const double loY = isPcs ? (yMed - 3.0 * madY) : (yMed + 2.5 * madY);
  for (std::size_t i = 0; i < xAll.size(); ++i) {
    const double xv = xAll[i], yv = yAll[i];
    if (xv >= loX && xv <= 0.78 && yv >= loY && yv <= 0.78) {
      xs.push_back(xv - xMed);
      ys.push_back(yv - yMed);
    }
  }
  // Fallback if image is mostly flat or low-SNR
  if (xs.size() < 40) {
    xs.clear(); ys.clear();
    for (std::size_t i = 0; i < xAll.size(); ++i) {
      if (xAll[i] <= 0.85 && yAll[i] <= 0.85) {
        xs.push_back(xAll[i] - xMed);
        ys.push_back(yAll[i] - yMed);
      }
    }
  }

  // Deterministic Theil-Sen median-of-slopes seed (immune to up to ~29% outliers)
  const std::size_t ns = xs.size();
  std::vector<double> slopes;
  if (ns >= 4) {
    slopes.reserve(3000);
    const std::size_t stride = std::max<std::size_t>(1, ns / 60);
    for (std::size_t i = 0; i < ns && slopes.size() < 3000; i += stride) {
      for (std::size_t j = i + stride; j < ns && slopes.size() < 3000; j += stride * 2 + 1) {
        const double d = xs[j] - xs[i];
        if (std::abs(d) > 2.0 * madX) {
          const double sl = (ys[j] - ys[i]) / d;
          if (std::isfinite(sl) && sl > 0.0 && sl < 100.0) slopes.push_back(sl);
        }
      }
    }
  }
  double k = slopes.empty() ? 1.0 : (isPcs ? PercentileVec(slopes, 0.35) : MedianVec(slopes));
  double b = 0.0;

  // Iteratively Reweighted Huber Regression (asymmetric upper down-weight in PCS mode to reject Ha emission!)
  double resMad = madY;
  for (int iter = 0; iter < 12 && ns >= 4; ++iter) {
    std::vector<double> res(ns);
    for (std::size_t i = 0; i < ns; ++i) res[i] = ys[i] - (k * xs[i] + b);
    std::vector<double> absRes(ns);
    for (std::size_t i = 0; i < ns; ++i) absRes[i] = std::abs(res[i]);
    resMad = std::max(1e-7, MedianVec(absRes) * 1.4826);
    const double delta = 1.345 * resMad;

    double sw = 0.0, swx = 0.0, swy = 0.0, swxx = 0.0, swxy = 0.0;
    for (std::size_t i = 0; i < ns; ++i) {
      const double r = res[i];
      double w = 1.0;
      if (isPcs && r > 1.8 * resMad) {
        // Strong asymmetric downweight on positive emission excess above the continuum ridge
        w = (0.35 * resMad) / std::max(1e-9, r * r / resMad);
      } else if (std::abs(r) > delta) {
        w = delta / std::abs(r);
      }
      sw += w;
      swx += w * xs[i];
      swy += w * ys[i];
      swxx += w * xs[i] * xs[i];
      swxy += w * xs[i] * ys[i];
    }
    const double det = sw * swxx - swx * swx;
    if (det > 1e-18) {
      const double newK = (sw * swxy - swx * swy) / det;
      const double newB = (swy - newK * swx) / sw;
      if (std::isfinite(newK) && std::isfinite(newB)) {
        k = newK;
        b = newB;
      }
    }
  }

  // Convert back to absolute coordinates: y = k * x + bAbs
  const double bAbs = (yMed + b) - k * xMed;

  // Weighted R^2 over inliers (|res| <= 3 * resMad)
  double yInMean = 0.0;
  std::size_t inCnt = 0;
  for (std::size_t i = 0; i < ns; ++i) {
    if (std::abs(ys[i] - (k * xs[i] + b)) <= 3.0 * resMad) { yInMean += ys[i]; ++inCnt; }
  }
  double ssTot = 0.0, ssRes = 0.0;
  if (inCnt >= 8) {
    yInMean /= static_cast<double>(inCnt);
    for (std::size_t i = 0; i < ns; ++i) {
      const double r = ys[i] - (k * xs[i] + b);
      if (std::abs(r) <= 3.0 * resMad) {
        ssRes += r * r;
        const double d = ys[i] - yInMean;
        ssTot += d * d;
      }
    }
  }
  const double r2 = ssTot > 1e-18 ? std::clamp(1.0 - ssRes / ssTot, 0.0, 1.0) : 0.0;

  // Predict PCS negative clipping (dark rings around stars/continuum) across k multipliers
  auto evalNegClip = [&](double kTry) -> double {
    if (xAll.empty()) return 0.0;
    std::size_t negCnt = 0;
    const double negThresh = -2.5 * madY;
    for (std::size_t i = 0; i < xAll.size(); ++i) {
      const double sub = (yAll[i] - yMed) - kTry * (xAll[i] - xMed);
      if (sub < negThresh) ++negCnt;
    }
    return 100.0 * static_cast<double>(negCnt) / static_cast<double>(xAll.size());
  };
  const double predNegPct = evalNegClip(k);
  const bool overSubRisk = isPcs && predNegPct > 1.5;

  const std::string pmExpr = isPcs
      ? ("$T - " + FmtNum(k, 4) + " * (" + std::string(refId) + " - med(" + std::string(refId) + "))")
      : (FmtNum(k, 5) + " * " + std::string(refId) + (bAbs >= 0 ? " + " : " - ") + FmtNum(std::abs(bAbs), 6));

  std::vector<std::string> warnings;
  if (r2 < 0.70) warnings.push_back("Moderate/low inlier linear fit R^2=" + FmtNum(r2, 3) + "; verify both views are linear & registered");
  if (overSubRisk) warnings.push_back("Predicted PCS dark-ring over-subtraction on " + FmtNum(predNegPct, 2) + "% of pixels; try k*0.92 (" + FmtNum(k * 0.92, 4) + ")");

  static constexpr double kMults[4] = {0.85, 0.92, 1.0, 1.08};
  std::ostringstream os;
  os << "{\"viewId\":" << EscJson(targetId)
     << ",\"referenceViewId\":" << EscJson(refId)
     << ",\"mode\":" << EscJson(mode)
     << ",\"precision\":\"float32_native\""
     << ",\"rect\":[" << rect[0] << ',' << rect[1] << ',' << rect[2] << ',' << rect[3] << ']'
     << ",\"totalSamples\":" << xAll.size()
     << ",\"fitSampleCount\":" << ns
     << ",\"inlierCount\":" << inCnt
     << ",\"slopeK\":" << FmtNum(k, 5)
     << ",\"interceptB\":" << FmtNum(bAbs, 6)
     << ",\"r2\":" << FmtNum(r2, 4)
     << ",\"residualMad\":" << FmtNum(resMad, 6)
     << ",\"targetSkyMedian\":" << FmtNum(yMed, 6)
     << ",\"referenceSkyMedian\":" << FmtNum(xMed, 6)
     << ",\"predictedNegClipPct\":" << FmtNum(predNegPct, 2)
     << ",\"overSubtractionRisk\":" << (overSubRisk ? "true" : "false")
     << ",\"pixelMathExpression\":" << EscJson(pmExpr)
     << ",\"sensitivity\":[";
  for (int i = 0; i < 4; ++i) {
    if (i) os << ',';
    const double kt = k * kMults[i];
    os << "{\"factor\":" << FmtNum(kMults[i], 2) << ",\"k\":" << FmtNum(kt, 5)
       << ",\"predictedNegClipPct\":" << FmtNum(evalNegClip(kt), 2) << '}';
  }
  os << "],\"warnings\":[";
  for (std::size_t i = 0; i < warnings.size(); ++i) { if (i) os << ','; os << EscJson(warnings[i]); }
  os << "]}";
  return os.str();
}

// ---------------------------------------------------------------------------
// 5. Linear Trail (Radon) & Extended Bright-Star Halo (15-120px) Artifact Scanner
// ---------------------------------------------------------------------------

inline std::string ComputeArtifactScanJson(
    const PlanarFloatImage& img,
    std::string_view viewId,
    int maxTrails = 8,
    double trailSnrThreshold = 6.0,
    int maxHaloStars = 8,
    int maxHaloRadiusPx = 120) {
  const int W = img.width, H = img.height;
  const auto fullLum = ExtractLuminancePlane(img);

  // --- Part A: Fast Radon Satellite/Airplane Trail Detection ---
  const int maxWork = 640;
  const double workScale = std::max(W, H) > maxWork ? (static_cast<double>(maxWork) / static_cast<double>(std::max(W, H))) : 1.0;
  const int ww = std::max(32, static_cast<int>(std::round(W * workScale)));
  const int wh = std::max(32, static_cast<int>(std::round(H * workScale)));
  std::vector<float> work(static_cast<std::size_t>(ww) * static_cast<std::size_t>(wh), 0.0f);
  const double sx = static_cast<double>(W) / static_cast<double>(ww);
  const double sy = static_cast<double>(H) / static_cast<double>(wh);
  for (int y = 0; y < wh; ++y) {
    const int y0 = std::min(H - 1, static_cast<int>(y * sy));
    const int y1 = std::min(H, std::max(y0 + 1, static_cast<int>((y + 1) * sy)));
    for (int x = 0; x < ww; ++x) {
      const int x0 = std::min(W - 1, static_cast<int>(x * sx));
      const int x1 = std::min(W, std::max(x0 + 1, static_cast<int>((x + 1) * sx)));
      double sum = 0.0;
      int cnt = 0;
      for (int yy = y0; yy < y1; ++yy)
        for (int xx = x0; xx < x1; ++xx) { sum += fullLum[static_cast<std::size_t>(yy * W + xx)]; ++cnt; }
      work[static_cast<std::size_t>(y * ww + x)] = static_cast<float>(sum / std::max(1, cnt));
    }
  }

  std::vector<float> bgEnv;
  BoxBlur2D(work, bgEnv, ww, wh, 5);
  std::vector<float> hp(work.size(), 0.0f);
  std::vector<double> hpSample;
  hpSample.reserve(work.size() / 4 + 1);
  for (std::size_t i = 0; i < work.size(); ++i) {
    hp[i] = work[i] - bgEnv[i];
    if ((i & 3u) == 0u) hpSample.push_back(hp[i]);
  }
  const double hpMed = MedianVec(hpSample);
  for (double& v : hpSample) v = std::abs(v - hpMed);
  const double hpSig = std::max(1e-6, MedianVec(hpSample) * 1.4826);

  // Robustly clip star spikes to [-3*sig, +3.5*sig] so bright stars never spoof straight trails!
  for (float& v : hp) {
    const double z = (static_cast<double>(v) - hpMed) / hpSig;
    v = static_cast<float>(std::clamp(z, -3.0, 3.5));
  }

  const int maxRho = static_cast<int>(std::ceil(std::hypot(static_cast<double>(ww), static_cast<double>(wh))));
  const int numRho = 2 * maxRho + 1;
  const int minLineLen = std::max(32, static_cast<int>(std::min(ww, wh) * 0.35));
  const double cx = ww * 0.5, cy = wh * 0.5;

  struct TrailCand {
    int thetaDeg;
    int rho;
    double snr;
    double continuity;
    double x0, y0, x1, y1;
    double lengthPx;
  };
  std::vector<TrailCand> rawCands;
  std::vector<double> rhoSum(static_cast<std::size_t>(numRho), 0.0);
  std::vector<int> rhoCnt(static_cast<std::size_t>(numRho), 0);

  constexpr double kPi = 3.14159265358979323846;
  for (int th = 0; th < 180; ++th) {
    const double rad = th * kPi / 180.0;
    const double ct = std::cos(rad), st = std::sin(rad);
    std::fill(rhoSum.begin(), rhoSum.end(), 0.0);
    std::fill(rhoCnt.begin(), rhoCnt.end(), 0);

    for (int y = 2; y < wh - 2; ++y) {
      const double dy = (y - cy) * st;
      const int row = y * ww;
      for (int x = 2; x < ww - 2; ++x) {
        const int rIdx = static_cast<int>(std::llround((x - cx) * ct + dy)) + maxRho;
        if (rIdx >= 0 && rIdx < numRho) {
          rhoSum[static_cast<std::size_t>(rIdx)] += hp[static_cast<std::size_t>(row + x)];
          ++rhoCnt[static_cast<std::size_t>(rIdx)];
        }
      }
    }

    for (int ri = 1; ri < numRho - 1; ++ri) {
      const int cnt = rhoCnt[static_cast<std::size_t>(ri)];
      if (cnt < minLineLen) continue;
      if (rhoSum[static_cast<std::size_t>(ri)] < rhoSum[static_cast<std::size_t>(ri - 1)] ||
          rhoSum[static_cast<std::size_t>(ri)] < rhoSum[static_cast<std::size_t>(ri + 1)]) {
        continue;
      }
      // 3-bin smooth around peak rho to capture 1-3px wide trails cleanly
      const double sum3 = rhoSum[static_cast<std::size_t>(ri)] +
                          0.5 * rhoSum[static_cast<std::size_t>(ri - 1)] +
                          0.5 * rhoSum[static_cast<std::size_t>(ri + 1)];
      const double cnt3 = static_cast<double>(cnt) +
                          0.5 * static_cast<double>(rhoCnt[static_cast<std::size_t>(ri - 1)]) +
                          0.5 * static_cast<double>(rhoCnt[static_cast<std::size_t>(ri + 1)]);
      const double snr = sum3 / std::sqrt(std::max(1.0, cnt3));
      if (snr < trailSnrThreshold) continue;

      // Verify chord continuity along the line (zero-mean on noise; rejects collinear random stars & bowtie lobes)
      const double rhoVal = static_cast<double>(ri - maxRho);
      const double dirX = -st, dirY = ct; // unit vector along the line
      const double p0x = cx + rhoVal * ct, p0y = cy + rhoVal * st;
      const int tSpan = maxRho;
      int segTotal = 0, segPos = 0;
      double firstT = 1e9, lastT = -1e9;
      double curSegSum = 0.0;
      int curSegCnt = 0;
      for (int t = -tSpan; t <= tSpan; ++t) {
        const int px = static_cast<int>(std::llround(p0x + t * dirX));
        const int py = static_cast<int>(std::llround(p0y + t * dirY));
        if (px < 2 || px >= ww - 2 || py < 2 || py >= wh - 2) continue;
        curSegSum += hp[static_cast<std::size_t>(py * ww + px)];
        ++curSegCnt;
        if (curSegCnt >= 10) {
          ++segTotal;
          if (curSegSum / curSegCnt > 0.65) {
            ++segPos;
            if (t - 9 < firstT) firstT = t - 9;
            if (t > lastT) lastT = t;
          }
          curSegSum = 0.0;
          curSegCnt = 0;
        }
      }
      if (segTotal < 3) continue;
      const double cont = static_cast<double>(segPos) / static_cast<double>(segTotal);
      if (cont < 0.60 || lastT <= firstT) continue;

      const double fx0 = std::clamp((p0x + firstT * dirX) * sx, 0.0, static_cast<double>(W - 1));
      const double fy0 = std::clamp((p0y + firstT * dirY) * sy, 0.0, static_cast<double>(H - 1));
      const double fx1 = std::clamp((p0x + lastT * dirX) * sx, 0.0, static_cast<double>(W - 1));
      const double fy1 = std::clamp((p0y + lastT * dirY) * sy, 0.0, static_cast<double>(H - 1));
      const double lenPx = std::hypot(fx1 - fx0, fy1 - fy0);
      if (lenPx < std::min(W, H) * 0.30) continue;
      rawCands.push_back({th, ri - maxRho, snr, cont, fx0, fy0, fx1, fy1, lenPx});
    }
  }

  std::sort(rawCands.begin(), rawCands.end(), [](const TrailCand& a, const TrailCand& b) {
    return a.snr * a.continuity > b.snr * b.continuity;
  });
  std::vector<TrailCand> trails;
  for (const auto& c : rawCands) {
    if (static_cast<int>(trails.size()) >= maxTrails) break;
    bool dup = false;
    for (const auto& k : trails) {
      int dth = std::abs(c.thetaDeg - k.thetaDeg);
      if (dth > 90) dth = 180 - dth;
      const double dr = (std::abs(c.thetaDeg - k.thetaDeg) > 90) ? std::abs(c.rho + k.rho) : std::abs(c.rho - k.rho);
      if (dth <= 14 && dr <= 28.0) { dup = true; break; }
    }
    if (!dup) trails.push_back(c);
  }

  // --- Part B: Extended Bright-Star Halo Overflow (15..maxHaloRadiusPx) ---
  const int haloR = std::clamp(maxHaloRadiusPx, 30, std::max(30, std::min(W, H) / 4));
  // Global sky baseline for star peak detection
  std::vector<double> lumS;
  const int stepS = std::max(1, static_cast<int>(std::sqrt(static_cast<double>(W) * H / 60000.0)));
  for (int y = 0; y < H; y += stepS)
    for (int x = 0; x < W; x += stepS) lumS.push_back(fullLum[static_cast<std::size_t>(y * W + x)]);
  const double skyMed = MedianVec(lumS);
  for (double& v : lumS) v = std::abs(v - skyMed);
  const double skySig = std::max(1e-6, MedianVec(lumS) * 1.4826);
  const float peakCut = static_cast<float>(std::min(0.85, skyMed + std::max(0.18, 25.0 * skySig)));

  struct StarPt { int x, y; float peak; };
  std::vector<StarPt> brightPeaks;
  const int padB = std::min(haloR / 2, 24);
  for (int y = padB; y < H - padB; ++y) {
    const int row = y * W;
    for (int x = padB; x < W - padB; ++x) {
      const float v = fullLum[static_cast<std::size_t>(row + x)];
      if (v < peakCut) continue;
      // Local 5x5 maximum check
      bool isMax = true;
      for (int dy = -2; dy <= 2 && isMax; ++dy)
        for (int dx = -2; dx <= 2; ++dx)
          if (fullLum[static_cast<std::size_t>((y + dy) * W + (x + dx))] > v) { isMax = false; break; }
      if (isMax) brightPeaks.push_back({x, y, v});
    }
  }
  std::sort(brightPeaks.begin(), brightPeaks.end(), [](const StarPt& a, const StarPt& b) { return a.peak > b.peak; });
  std::vector<StarPt> topStars;
  for (const auto& s : brightPeaks) {
    if (static_cast<int>(topStars.size()) >= maxHaloStars) break;
    bool near = false;
    for (const auto& k : topStars) {
      if (std::hypot(static_cast<double>(s.x - k.x), static_cast<double>(s.y - k.y)) < std::max(25.0, haloR * 0.45)) {
        near = true; break;
      }
    }
    if (!near) topStars.push_back(s);
  }

  struct HaloReport {
    int x, y;
    double peak;
    int haloRadiusPx;
    int outerPeakRadiusPx;
    double haloExcessAboveBg;
    double haloContrastSigma;
    double wingExcessRatio;
    std::string severity;
  };
  std::vector<HaloReport> haloStars;

  for (const auto& st : topStars) {
    // Sample radial median profile in 2px radial bins from r=2..haloR
    const int nBins = haloR / 2;
    std::vector<double> rMed(static_cast<std::size_t>(nBins + 1), skyMed);
    std::vector<double> ringVals;
    for (int b = 1; b <= nBins; ++b) {
      const double rad = b * 2.0;
      const int nAng = std::clamp(static_cast<int>(2.0 * kPi * rad), 16, 72);
      ringVals.clear();
      ringVals.reserve(static_cast<std::size_t>(nAng));
      for (int a = 0; a < nAng; ++a) {
        const double ang = (2.0 * kPi * a) / nAng;
        const int px = static_cast<int>(std::llround(st.x + rad * std::cos(ang)));
        const int py = static_cast<int>(std::llround(st.y + rad * std::sin(ang)));
        if (px >= 0 && px < W && py >= 0 && py < H) {
          ringVals.push_back(fullLum[static_cast<std::size_t>(py * W + px)]);
        }
      }
      if (ringVals.size() >= 8) rMed[static_cast<std::size_t>(b)] = MedianVec(ringVals);
    }

    // Outer local background floor from [0.85*haloR .. haloR]
    std::vector<double> outerBg;
    const int bgStartBin = std::max(10, static_cast<int>(nBins * 0.85));
    for (int b = bgStartBin; b <= nBins; ++b) outerBg.push_back(rMed[static_cast<std::size_t>(b)]);
    const double locBg = MedianVec(outerBg);

    // Measure inner wing at r=6..12px (bins 3..6) to establish power-law decay baseline
    const double w6 = std::max(1e-6, rMed[3] - locBg);
    const double w12 = std::max(1e-6, rMed[6] - locBg);
    // Conservative Moffat wing exponent alpha >= 2.2 (typical PSF falls faster than r^-2.2)
    const double alpha = std::clamp(std::log(w6 / w12) / std::log(2.0), 2.2, 4.5);

    // Scan r = 16px .. 0.80*haloR (bins 8 .. bgStartBin-1) for extended ring/plateau excess
    int bestOuterBin = 0;
    double maxExcess = 0.0, maxWingRatio = 1.0;
    int extentBin = 0;
    for (int b = 8; b < bgStartBin; ++b) {
      const double rad = b * 2.0;
      const double excess = rMed[static_cast<std::size_t>(b)] - locBg;
      const double expectedWing = w12 * std::pow(12.0 / rad, alpha);
      const double wingRatio = excess / std::max(expectedWing, skySig * 0.5);
      if (excess > std::max(0.008, 3.0 * skySig) && wingRatio > 2.2) {
        extentBin = b;
        if (excess > maxExcess) {
          maxExcess = excess;
          maxWingRatio = wingRatio;
          bestOuterBin = b;
        }
      }
    }
    if (extentBin >= 8 && bestOuterBin >= 8) {
      const double cSig = maxExcess / skySig;
      std::string sev = (cSig > 12.0 || maxExcess > 0.04) ? "high" : (cSig > 5.0 ? "moderate" : "mild");
      haloStars.push_back({st.x, st.y, static_cast<double>(st.peak), extentBin * 2, bestOuterBin * 2,
                           maxExcess, cSig, maxWingRatio, sev});
    }
  }

  std::vector<std::string> warnings;
  if (!trails.empty()) {
    warnings.push_back("Detected " + std::to_string(trails.size()) +
                       " linear satellite/airplane trail(s); endpoints ready for repair mask generation");
  }
  if (!haloStars.empty()) {
    warnings.push_back("Detected " + std::to_string(haloStars.size()) +
                       " bright star(s) with extended 15-" + std::to_string(haloR) + "px optical/filter halo overflow");
  }
  const std::string verdict = (!trails.empty() && !haloStars.empty()) ? "trails-and-halos"
                            : !trails.empty() ? "trails-detected"
                            : !haloStars.empty() ? "halos-detected" : "clean";

  std::ostringstream os;
  os << "{\"viewId\":" << EscJson(viewId)
     << ",\"precision\":\"float32_native\""
     << ",\"width\":" << W << ",\"height\":" << H
     << ",\"trailCount\":" << trails.size()
     << ",\"haloStarCount\":" << haloStars.size()
     << ",\"trails\":[";
  for (std::size_t i = 0; i < trails.size(); ++i) {
    if (i) os << ',';
    const auto& t = trails[i];
    const double conf = std::clamp((t.snr / std::max(1.0, trailSnrThreshold * 1.5)) * t.continuity, 0.0, 1.0);
    os << "{\"x0\":" << FmtNum(t.x0, 1) << ",\"y0\":" << FmtNum(t.y0, 1)
       << ",\"x1\":" << FmtNum(t.x1, 1) << ",\"y1\":" << FmtNum(t.y1, 1)
       << ",\"angleDeg\":" << t.thetaDeg
       << ",\"lengthPx\":" << FmtNum(t.lengthPx, 1)
       << ",\"snr\":" << FmtNum(t.snr, 2)
       << ",\"continuity\":" << FmtNum(t.continuity, 3)
       << ",\"confidence\":" << FmtNum(conf, 3) << '}';
  }
  os << "],\"haloStars\":[";
  for (std::size_t i = 0; i < haloStars.size(); ++i) {
    if (i) os << ',';
    const auto& h = haloStars[i];
    os << "{\"x\":" << h.x << ",\"y\":" << h.y
       << ",\"peak\":" << FmtNum(h.peak, 4)
       << ",\"haloRadiusPx\":" << h.haloRadiusPx
       << ",\"outerPeakRadiusPx\":" << h.outerPeakRadiusPx
       << ",\"haloExcessAboveBg\":" << FmtNum(h.haloExcessAboveBg, 5)
       << ",\"haloContrastSigma\":" << FmtNum(h.haloContrastSigma, 2)
       << ",\"wingExcessRatio\":" << FmtNum(h.wingExcessRatio, 2)
       << ",\"severity\":" << EscJson(h.severity) << '}';
  }
  os << "],\"verdict\":" << EscJson(verdict)
     << ",\"warnings\":[";
  for (std::size_t i = 0; i < warnings.size(); ++i) { if (i) os << ','; os << EscJson(warnings[i]); }
  os << "]}";
  return os.str();
}

} // namespace sci
} // namespace bifrost
