#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <iomanip>
#include <limits>
#include <locale>
#include <sstream>
#include <string>
#include <vector>

namespace bifrost {

struct StarAuditCandidate {
  double x = 0.0;
  double y = 0.0;
  double fwhm = 3.0;
  double peak = 0.0;
  double flux = 0.0;
};

struct StarColorSample {
  double h = 0.0;
  double s = 0.0;
  double l = 0.0;
  int x = 0;
  int y = 0;
  bool nonPlanckian = false;
};

struct StarOffenderReport {
  std::string kind;        // dark_ring | color_fringe | chroma_blotch | clipped_core | hard_edge | healthy
  double x = 0.0;
  double y = 0.0;
  double fwhm = 0.0;
  double peak = 0.0;
  double localBgL = 0.0;
  double severity = 0.0;
  double darkRingDepth = 0.0;
  double haloSat = 0.0;
  std::string fringeKind = "none";
  double azimChromaStd = 0.0;
  int clippedPx = 0;
  double edgeRatio = 2.0;
  std::vector<double> radialL;
  std::vector<double> radialR;
  std::vector<double> radialG;
  std::vector<double> radialB;
};

struct StarPostAuditResult {
  std::string precision = "float32";
  int starCount = 0;
  bool isColor = false;
  double clippedPct = 0.0;
  double bleachedCorePct = 0.0;
  double darkRingPct = 0.0;
  double worstDarkRingDepth = 0.0;
  double colorFringePct = 0.0;
  std::string dominantFringe = "none";
  double meanHaloChroma = 0.0;
  double chromaBlotchPct = 0.0;
  double meanAzimChromaStd = 0.0;
  double nonPlanckianPct = 0.0;
  double magentaStarPct = 0.0;
  double greenStarPct = 0.0;
  double hardEdgePct = 0.0;
  std::vector<StarColorSample> colorSamples;
  std::vector<StarOffenderReport> worstStars;
};

namespace detail {

inline double QuantileOf(std::vector<double> v, double q) {
  if (v.empty()) return 0.0;
  const double clamped = std::clamp(q, 0.0, 1.0);
  const std::size_t idx = static_cast<std::size_t>(clamped * static_cast<double>(v.size() - 1));
  std::nth_element(v.begin(), v.begin() + static_cast<std::ptrdiff_t>(idx), v.end());
  return v[idx];
}

inline double TrimmedBgMedian(std::vector<double> v) {
  if (v.empty()) return 0.0;
  std::sort(v.begin(), v.end());
  // Reject top 20% brightest pixels in background annulus to resist neighboring stars.
  const std::size_t keep = std::max<std::size_t>(1, (v.size() * 4) / 5);
  return v[keep / 2];
}

inline double ComputeMad(const std::vector<double>& v, double med) {
  if (v.empty()) return 0.0;
  std::vector<double> dev;
  dev.reserve(v.size());
  for (double x : v) dev.push_back(std::abs(x - med));
  return 1.4826 * QuantileOf(std::move(dev), 0.5);
}

inline void RgbToHsv(double r, double g, double b, double& hDeg, double& s, double& v) {
  const double maxC = std::max({r, g, b});
  const double minC = std::min({r, g, b});
  const double delta = maxC - minC;
  v = maxC;
  s = maxC > 1e-6 ? delta / maxC : 0.0;
  if (delta <= 1e-7) {
    hDeg = 0.0;
    return;
  }
  if (maxC == r) hDeg = 60.0 * std::fmod((g - b) / delta, 6.0);
  else if (maxC == g) hDeg = 60.0 * ((b - r) / delta + 2.0);
  else hDeg = 60.0 * ((r - g) / delta + 4.0);
  if (hDeg < 0.0) hDeg += 360.0;
}

inline bool IsMagentaHue(double hDeg) {
  return hDeg >= 265.0 && hDeg <= 342.0;
}

inline bool IsGreenHue(double hDeg) {
  return hDeg >= 78.0 && hDeg <= 175.0;
}

inline bool IsNonPlanckianHue(double hDeg) {
  return IsMagentaHue(hDeg) || IsGreenHue(hDeg);
}

inline std::string ClassifyFringeHue(double hDeg) {
  if (hDeg >= 265.0 && hDeg < 305.0) return "purple";
  if (hDeg >= 305.0 && hDeg <= 342.0) return "magenta";
  if (hDeg >= 78.0 && hDeg < 155.0) return "green";
  if (hDeg >= 155.0 && hDeg < 205.0) return "cyan";
  if (hDeg >= 205.0 && hDeg < 265.0) return "blue";
  if (hDeg >= 35.0 && hDeg < 78.0) return "amber";
  return "red";
}

inline double InterpolateCrossingRadius(const std::vector<double>& profile, double target) {
  if (profile.size() < 2) return 1.0;
  for (std::size_t r = 1; r < profile.size(); ++r) {
    const double prev = profile[r - 1];
    const double cur = profile[r];
    if (cur <= target) {
      const double denom = prev - cur;
      const double frac = denom > 1e-7 ? std::clamp((prev - target) / denom, 0.0, 1.0) : 0.0;
      return static_cast<double>(r - 1) + frac;
    }
  }
  return static_cast<double>(profile.size() - 1);
}

inline std::string AuditJsonNum(double v) {
  if (!std::isfinite(v)) return "null";
  std::ostringstream os;
  os.imbue(std::locale::classic());
  os << std::setprecision(6) << v;
  return os.str();
}

inline std::string AuditJsonNumArray(const std::vector<double>& arr) {
  std::ostringstream os;
  os.imbue(std::locale::classic());
  os << '[';
  for (std::size_t i = 0; i < arr.size(); ++i) {
    if (i > 0) os << ',';
    os << AuditJsonNum(arr[i]);
  }
  os << ']';
  return os.str();
}

inline std::string AuditJsonStr(const std::string& s) {
  std::string out = "\"";
  for (char c : s) {
    if (c == '"' || c == '\\') out.push_back('\\');
    out.push_back(c);
  }
  out.push_back('"');
  return out;
}

}  // namespace detail

template <typename SampleFn>
StarPostAuditResult AnalyzeStarArtifacts(
    int width,
    int height,
    int channels,
    const std::vector<StarAuditCandidate>& candidates,
    SampleFn&& sample,
    int maxAnalyze = 120) {
  StarPostAuditResult result;
  const bool isColor = channels >= 3;
  result.isColor = isColor;
  if (width < 24 || height < 24 || candidates.empty()) return result;

  constexpr int kMaxR = 12;
  constexpr double kPi = 3.14159265358979323846;

  struct EvalStar {
    StarOffenderReport rep;
    bool clipped = false;
    bool bleached = false;
    bool darkRing = false;
    bool colorFringe = false;
    bool chromaBlotch = false;
    bool hardEdge = false;
    double darkRingScore = 0.0;
    double fringeScore = 0.0;
    double blotchScore = 0.0;
    double clipScore = 0.0;
    double edgeScore = 0.0;
    double flux = 0.0;
  };

  std::vector<EvalStar> evaluated;
  const std::size_t limit = std::min<std::size_t>(candidates.size(), static_cast<std::size_t>(std::max(1, maxAnalyze)));
  evaluated.reserve(limit);

  int clippedCount = 0;
  int bleachedCount = 0;
  int darkRingCount = 0;
  int fringeCount = 0;
  int blotchCount = 0;
  int nonPlanckianCount = 0;
  int magentaCount = 0;
  int greenCount = 0;
  int hardEdgeCount = 0;
  double haloChromaSum = 0.0;
  int haloChromaN = 0;
  double azimStdSum = 0.0;
  int azimStdN = 0;
  std::array<int, 7> fringeHist{};  // purple, magenta, green, cyan, blue, red, amber
  const std::array<const char*, 7> fringeNames = {"purple", "magenta", "green", "cyan", "blue", "red", "amber"};

  for (std::size_t i = 0; i < candidates.size() && evaluated.size() < limit; ++i) {
    const auto& cand = candidates[i];
    const double fwhm = std::clamp(std::isfinite(cand.fwhm) && cand.fwhm > 0.5 ? cand.fwhm : 3.0, 1.4, 10.0);
    const double rCore = std::max(1.3, 0.55 * fwhm);
    const double rSkirtIn = std::max(2.1, 1.05 * fwhm);
    const double rSkirtOut = std::min(static_cast<double>(kMaxR - 1), std::max(4.6, 2.35 * fwhm));
    const double rMoatOut = std::min(static_cast<double>(kMaxR), std::max(6.5, 3.30 * fwhm));
    const double rBgIn = std::max(rMoatOut + 0.5, std::max(7.5, 3.70 * fwhm));
    const double rBgOut = std::max(rBgIn + 2.5, std::max(10.5, 5.00 * fwhm));
    const int boxR = std::min(22, static_cast<int>(std::ceil(rBgOut)));

    const int cxI = static_cast<int>(std::lround(cand.x));
    const int cyI = static_cast<int>(std::lround(cand.y));
    if (cxI - boxR < 0 || cxI + boxR >= width || cyI - boxR < 0 || cyI + boxR >= height) continue;

    std::vector<double> bgLVec, bgRVec, bgGVec, bgBVec;
    std::array<std::vector<double>, 8> secBgL;
    std::array<std::vector<double>, 8> secMoatL;
    std::array<std::vector<double>, kMaxR + 1> ringL;
    std::array<double, kMaxR + 1> ringRSum{}, ringGSum{}, ringBSum{};
    std::array<int, kMaxR + 1> ringCnt{};

    double corePeakL = 0.0;
    double corePeakRGB = 0.0;
    double coreRSum = 0.0, coreGSum = 0.0, coreBSum = 0.0;
    int coreCnt = 0;
    int clippedPx = 0;
    const double clipSearchR = std::max(2.6, fwhm);

    double haloRSum = 0.0, haloGSum = 0.0, haloBSum = 0.0;
    int haloCnt = 0;
    double starRSum = 0.0, starGSum = 0.0, starBSum = 0.0;
    int starCnt = 0;

    std::array<double, 8> secHaloR{}, secHaloG{}, secHaloB{};
    std::array<int, 8> secHaloN{};

    for (int y = cyI - boxR; y <= cyI + boxR; ++y) {
      for (int x = cxI - boxR; x <= cxI + boxR; ++x) {
        const double dx = static_cast<double>(x) - cand.x;
        const double dy = static_cast<double>(y) - cand.y;
        const double dist = std::hypot(dx, dy);
        if (dist > rBgOut) continue;

        const double r = sample(x, y, 0);
        const double g = isColor ? sample(x, y, 1) : r;
        const double b = isColor ? sample(x, y, 2) : r;
        const double l = isColor ? (0.2126 * r + 0.7152 * g + 0.0722 * b) : r;
        const double maxRgb = std::max({r, g, b});

        const int rBin = static_cast<int>(std::lround(dist));
        if (rBin >= 0 && rBin <= kMaxR) {
          ringL[static_cast<std::size_t>(rBin)].push_back(l);
          ringRSum[static_cast<std::size_t>(rBin)] += r;
          ringGSum[static_cast<std::size_t>(rBin)] += g;
          ringBSum[static_cast<std::size_t>(rBin)] += b;
          ringCnt[static_cast<std::size_t>(rBin)] += 1;
        }

        double ang = std::atan2(dy, dx);
        if (ang < 0.0) ang += 2.0 * kPi;
        const int sec = std::clamp(static_cast<int>(ang / (0.25 * kPi)), 0, 7);

        if (dist <= clipSearchR) {
          if (l > corePeakL) corePeakL = l;
          if (maxRgb > corePeakRGB) corePeakRGB = maxRgb;
          if (maxRgb >= 0.985) ++clippedPx;
        }
        if (dist <= rCore) {
          coreRSum += r;
          coreGSum += g;
          coreBSum += b;
          ++coreCnt;
        }
        if (dist <= rSkirtOut) {
          starRSum += r;
          starGSum += g;
          starBSum += b;
          ++starCnt;
        }
        if (dist >= rSkirtIn && dist <= rSkirtOut) {
          haloRSum += r;
          haloGSum += g;
          haloBSum += b;
          ++haloCnt;
        }
        if (dist >= std::max(1.4, 0.75 * fwhm) && dist <= rSkirtOut) {
          secHaloR[static_cast<std::size_t>(sec)] += r;
          secHaloG[static_cast<std::size_t>(sec)] += g;
          secHaloB[static_cast<std::size_t>(sec)] += b;
          secHaloN[static_cast<std::size_t>(sec)] += 1;
        }
        if (dist >= rSkirtIn && dist <= rMoatOut) {
          secMoatL[static_cast<std::size_t>(sec)].push_back(l);
        }
        if (dist >= rBgIn && dist <= rBgOut) {
          bgLVec.push_back(l);
          bgRVec.push_back(r);
          bgGVec.push_back(g);
          bgBVec.push_back(b);
          secBgL[static_cast<std::size_t>(sec)].push_back(l);
        }
      }
    }

    if (bgLVec.size() < 16 || coreCnt == 0 || haloCnt < 4) continue;
    const double bgL = detail::TrimmedBgMedian(bgLVec);
    const double bgR = detail::TrimmedBgMedian(bgRVec);
    const double bgG = detail::TrimmedBgMedian(bgGVec);
    const double bgB = detail::TrimmedBgMedian(bgBVec);
    const double bgMadL = detail::ComputeMad(bgLVec, bgL);
    const double ampL = corePeakL - bgL;
    if (ampL < std::max(0.015, 6.0 * bgMadL)) continue;

    std::vector<double> radL(kMaxR + 1, bgL);
    std::vector<double> radR(kMaxR + 1, bgR);
    std::vector<double> radG(kMaxR + 1, bgG);
    std::vector<double> radB(kMaxR + 1, bgB);
    for (int r = 0; r <= kMaxR; ++r) {
      const auto ri = static_cast<std::size_t>(r);
      if (!ringL[ri].empty()) radL[ri] = detail::QuantileOf(ringL[ri], 0.5);
      if (ringCnt[ri] > 0) {
        const double inv = 1.0 / static_cast<double>(ringCnt[ri]);
        radR[ri] = ringRSum[ri] * inv;
        radG[ri] = ringGSum[ri] * inv;
        radB[ri] = ringBSum[ri] * inv;
      }
    }

    EvalStar ev;
    ev.flux = cand.flux;
    ev.rep.x = cand.x;
    ev.rep.y = cand.y;
    ev.rep.fwhm = fwhm;
    ev.rep.peak = corePeakRGB;
    ev.rep.localBgL = bgL;
    ev.rep.clippedPx = clippedPx;
    ev.rep.radialL = radL;
    ev.rep.radialR = radR;
    ev.rep.radialG = radG;
    ev.rep.radialB = radB;

    // 1) Core clipping / flat-top & bleached white core
    const double coreMeanR = coreRSum / coreCnt;
    const double coreMeanG = coreGSum / coreCnt;
    const double coreMeanB = coreBSum / coreCnt;
    double coreH = 0.0, coreS = 0.0, coreV = 0.0;
    detail::RgbToHsv(
        std::max(0.0, coreMeanR - bgR),
        std::max(0.0, coreMeanG - bgG),
        std::max(0.0, coreMeanB - bgB),
        coreH, coreS, coreV);

    const double haloMeanR = haloRSum / haloCnt;
    const double haloMeanG = haloGSum / haloCnt;
    const double haloMeanB = haloBSum / haloCnt;
    const double dHaloR = std::max(0.0, haloMeanR - bgR);
    const double dHaloG = std::max(0.0, haloMeanG - bgG);
    const double dHaloB = std::max(0.0, haloMeanB - bgB);
    const double haloSignal = std::max({dHaloR, dHaloG, dHaloB});
    double haloH = 0.0, haloS = 0.0, haloV = 0.0;
    detail::RgbToHsv(dHaloR, dHaloG, dHaloB, haloH, haloS, haloV);
    ev.rep.haloSat = haloSignal > std::max(0.012, 2.0 * bgMadL) ? haloS : 0.0;

    ev.clipped = (corePeakRGB >= 0.985 && clippedPx >= 3);
    ev.bleached = isColor && (corePeakRGB >= 0.94 && coreS < 0.09 && haloS > 0.22 && haloSignal > std::max(0.015, 2.5 * bgMadL));
    if (ev.clipped) {
      ++clippedCount;
      ev.clipScore = std::clamp(static_cast<double>(clippedPx) / 18.0, 0.25, 1.0);
    }
    if (ev.bleached) ++bleachedCount;

    // 2) Dark Ring / Moat (requires ring dip below outer background across >= 5 of 8 angular sectors)
    const int moatStart = std::max(2, static_cast<int>(std::lround(rSkirtIn)));
    const int moatEnd = std::min(kMaxR, static_cast<int>(std::lround(rMoatOut)));
    double maxDip = 0.0;
    for (int r = moatStart; r <= moatEnd; ++r) {
      const double dip = bgL - radL[static_cast<std::size_t>(r)];
      if (dip > maxDip) maxDip = dip;
    }
    const double dipThresh = std::max(0.005, std::max(1.8 * bgMadL, 0.035 * bgL));
    int dipSectors = 0;
    int validBgSectors = 0;
    for (int sec = 0; sec < 8; ++sec) {
      const auto si = static_cast<std::size_t>(sec);
      if (secMoatL[si].empty() || secBgL[si].empty()) continue;
      ++validBgSectors;
      const double sBg = detail::TrimmedBgMedian(secBgL[si]);
      const double sMoat = detail::QuantileOf(secMoatL[si], 0.35);
      if (sBg - sMoat > dipThresh * 0.85) ++dipSectors;
    }
    ev.rep.darkRingDepth = std::max(0.0, maxDip);
    ev.darkRing = (maxDip > dipThresh) && (validBgSectors >= 6 ? dipSectors >= 5 : dipSectors >= 4);
    if (ev.darkRing) {
      ++darkRingCount;
      if (maxDip > result.worstDarkRingDepth) result.worstDarkRingDepth = maxDip;
      ev.darkRingScore = std::clamp(maxDip / std::max(0.03, 0.25 * bgL), 0.2, 1.0);
    }

    // 3) Chromatic Fringe & Channel Radius Spread
    if (isColor && haloSignal > std::max(0.015, 2.5 * bgMadL)) {
      haloChromaSum += haloS;
      ++haloChromaN;

      auto halfRadius = [&](const std::vector<double>& radC, double bgC) {
        const double pk = std::max(1e-5, radC[0] - bgC);
        std::vector<double> norm(radC.size(), 0.0);
        for (std::size_t k = 0; k < radC.size(); ++k) norm[k] = (radC[k] - bgC) / pk;
        return detail::InterpolateCrossingRadius(norm, 0.5);
      };
      const double rR = halfRadius(radR, bgR);
      const double rG = halfRadius(radG, bgG);
      const double rB = halfRadius(radB, bgB);
      const double chSpread = std::max({rR, rG, rB}) - std::min({rR, rG, rB});
      const bool nonPlanckHalo = detail::IsNonPlanckianHue(haloH);

      ev.colorFringe = (haloS > 0.46 && (haloS - coreS > 0.20 || chSpread > 0.35)) ||
                       (haloS > 0.30 && nonPlanckHalo);
      if (ev.colorFringe) {
        ++fringeCount;
        ev.rep.fringeKind = detail::ClassifyFringeHue(haloH);
        for (std::size_t fi = 0; fi < fringeNames.size(); ++fi) {
          if (ev.rep.fringeKind == fringeNames[fi]) fringeHist[fi] += 1;
        }
        ev.fringeScore = std::clamp(haloS * (nonPlanckHalo ? 1.25 : 0.9) + 0.25 * chSpread, 0.2, 1.0);
      }
    }

    // 4) Azimuthal Chroma Blotch Variance + Planckian Locus Star Color
    if (isColor) {
      std::vector<std::array<double, 3>> secChrom;
      for (int sec = 0; sec < 8; ++sec) {
        const auto si = static_cast<std::size_t>(sec);
        if (secHaloN[si] == 0) continue;
        const double inv = 1.0 / static_cast<double>(secHaloN[si]);
        const double dr = std::max(0.0, secHaloR[si] * inv - bgR);
        const double dg = std::max(0.0, secHaloG[si] * inv - bgG);
        const double db = std::max(0.0, secHaloB[si] * inv - bgB);
        const double sum = dr + dg + db;
        if (sum > std::max(0.03, 4.0 * bgMadL)) {
          secChrom.push_back({dr / sum, dg / sum, db / sum});
        }
      }
      if (secChrom.size() >= 6) {
        double mr = 0.0, mg = 0.0, mb = 0.0;
        for (const auto& c : secChrom) { mr += c[0]; mg += c[1]; mb += c[2]; }
        const double inv = 1.0 / static_cast<double>(secChrom.size());
        mr *= inv; mg *= inv; mb *= inv;
        double varSum = 0.0;
        for (const auto& c : secChrom) {
          const double er = c[0] - mr, eg = c[1] - mg, eb = c[2] - mb;
          varSum += er * er + eg * eg + eb * eb;
        }
        const double azimStd = std::sqrt(varSum * inv);
        ev.rep.azimChromaStd = azimStd;
        azimStdSum += azimStd;
        ++azimStdN;
        if (azimStd > 0.068) {
          ev.chromaBlotch = true;
          ++blotchCount;
          ev.blotchScore = std::clamp(azimStd / 0.16, 0.2, 1.0);
        }
      }

      if (starCnt > 0) {
        const double inv = 1.0 / static_cast<double>(starCnt);
        const double netR = std::max(0.0, starRSum * inv - bgR);
        const double netG = std::max(0.0, starGSum * inv - bgG);
        const double netB = std::max(0.0, starBSum * inv - bgB);
        const double netMax = std::max({netR, netG, netB});
        if (netMax > std::max(0.015, 3.0 * bgMadL)) {
          double sh = 0.0, ss = 0.0, sv = 0.0;
          detail::RgbToHsv(netR, netG, netB, sh, ss, sv);
          const bool isMag = ss >= 0.22 && detail::IsMagentaHue(sh);
          const bool isGrn = ss >= 0.22 && detail::IsGreenHue(sh);
          const bool nonP = isMag || isGrn;
          if (isMag) ++magentaCount;
          if (isGrn) ++greenCount;
          if (nonP) ++nonPlanckianCount;
          if (result.colorSamples.size() < 80) {
            result.colorSamples.push_back({sh, ss, std::clamp(corePeakL, 0.0, 1.0), cxI, cyI, nonP});
          }
        }
      }
    }

    // 5) Hard Cutout Edge ("Pasted-On" Star Look)
    std::vector<double> normL(kMaxR + 1, 0.0);
    double maxDrop = 0.0;
    for (int r = 0; r <= kMaxR; ++r) {
      normL[static_cast<std::size_t>(r)] = (radL[static_cast<std::size_t>(r)] - bgL) / ampL;
      if (r > 0) {
        const double drop = normL[static_cast<std::size_t>(r - 1)] - normL[static_cast<std::size_t>(r)];
        if (drop > maxDrop) maxDrop = drop;
      }
    }
    const double r50 = detail::InterpolateCrossingRadius(normL, 0.50);
    const double r10 = detail::InterpolateCrossingRadius(normL, 0.10);
    const double edgeRatio = r50 > 0.35 ? (r10 / r50) : 2.0;
    ev.rep.edgeRatio = edgeRatio;
    if (fwhm >= 2.2 && ampL >= 0.12 && (edgeRatio < 1.38 || (maxDrop > 0.72 && clippedPx >= 2))) {
      ev.hardEdge = true;
      ++hardEdgeCount;
      ev.edgeScore = std::clamp((1.55 - edgeRatio) / 0.55 + (maxDrop > 0.72 ? 0.35 : 0.0), 0.2, 1.0);
    }

    evaluated.push_back(std::move(ev));
  }

  const int n = static_cast<int>(evaluated.size());
  result.starCount = n;
  if (n == 0) return result;

  const double pctScale = 100.0 / static_cast<double>(n);
  result.clippedPct = clippedCount * pctScale;
  result.bleachedCorePct = bleachedCount * pctScale;
  result.darkRingPct = darkRingCount * pctScale;
  result.colorFringePct = fringeCount * pctScale;
  result.chromaBlotchPct = blotchCount * pctScale;
  result.nonPlanckianPct = nonPlanckianCount * pctScale;
  result.magentaStarPct = magentaCount * pctScale;
  result.greenStarPct = greenCount * pctScale;
  result.hardEdgePct = hardEdgeCount * pctScale;
  result.meanHaloChroma = haloChromaN > 0 ? haloChromaSum / static_cast<double>(haloChromaN) : 0.0;
  result.meanAzimChromaStd = azimStdN > 0 ? azimStdSum / static_cast<double>(azimStdN) : 0.0;

  int bestFringeCnt = 0;
  for (std::size_t fi = 0; fi < fringeHist.size(); ++fi) {
    if (fringeHist[fi] > bestFringeCnt) {
      bestFringeCnt = fringeHist[fi];
      result.dominantFringe = fringeNames[fi];
    }
  }

  // Pick up to 4 distinct Worst-Offender showcase stars (1 per defect type, fallback to cleanest bright stars).
  std::vector<bool> used(evaluated.size(), false);
  auto pickBest = [&](const std::string& kind, auto scoreFn) {
    if (result.worstStars.size() >= 4) return;
    std::size_t bestIdx = evaluated.size();
    double bestScore = 0.0;
    for (std::size_t idx = 0; idx < evaluated.size(); ++idx) {
      if (used[idx]) continue;
      const double sc = scoreFn(evaluated[idx]);
      if (sc > bestScore) {
        bestScore = sc;
        bestIdx = idx;
      }
    }
    if (bestIdx < evaluated.size()) {
      used[bestIdx] = true;
      auto rep = evaluated[bestIdx].rep;
      rep.kind = kind;
      rep.severity = bestScore;
      result.worstStars.push_back(std::move(rep));
    }
  };

  pickBest("dark_ring", [](const EvalStar& e) { return e.darkRing ? e.darkRingScore : 0.0; });
  pickBest("color_fringe", [](const EvalStar& e) { return e.colorFringe ? e.fringeScore : 0.0; });
  pickBest("chroma_blotch", [](const EvalStar& e) { return e.chromaBlotch ? e.blotchScore : 0.0; });
  pickBest("clipped_core", [](const EvalStar& e) { return e.clipped ? e.clipScore : 0.0; });
  pickBest("hard_edge", [](const EvalStar& e) { return e.hardEdge ? e.edgeScore : 0.0; });

  // Fill up to 2 healthy bright reference stars if image has very few/no defects so user can still verify RGB radial curves!
  while (result.worstStars.size() < 2) {
    std::size_t bestIdx = evaluated.size();
    double bestFlux = -1.0;
    for (std::size_t idx = 0; idx < evaluated.size(); ++idx) {
      if (used[idx]) continue;
      if (evaluated[idx].flux > bestFlux) {
        bestFlux = evaluated[idx].flux;
        bestIdx = idx;
      }
    }
    if (bestIdx >= evaluated.size()) break;
    used[bestIdx] = true;
    auto rep = evaluated[bestIdx].rep;
    rep.kind = "healthy";
    rep.severity = 0.0;
    result.worstStars.push_back(std::move(rep));
  }

  return result;
}

inline std::string SerializeStarPostAuditJson(const StarPostAuditResult& r) {
  using namespace detail;
  std::ostringstream os;
  os.imbue(std::locale::classic());
  os << "{\"precision\":" << AuditJsonStr(r.precision)
     << ",\"starCount\":" << r.starCount
     << ",\"isColor\":" << (r.isColor ? "true" : "false")
     << ",\"clippedPct\":" << AuditJsonNum(r.clippedPct)
     << ",\"bleachedCorePct\":" << AuditJsonNum(r.bleachedCorePct)
     << ",\"darkRingPct\":" << AuditJsonNum(r.darkRingPct)
     << ",\"worstDarkRingDepth\":" << AuditJsonNum(r.worstDarkRingDepth)
     << ",\"colorFringePct\":" << AuditJsonNum(r.colorFringePct)
     << ",\"dominantFringe\":" << AuditJsonStr(r.dominantFringe)
     << ",\"meanHaloChroma\":" << AuditJsonNum(r.meanHaloChroma)
     << ",\"chromaBlotchPct\":" << AuditJsonNum(r.chromaBlotchPct)
     << ",\"meanAzimChromaStd\":" << AuditJsonNum(r.meanAzimChromaStd)
     << ",\"nonPlanckianPct\":" << AuditJsonNum(r.nonPlanckianPct)
     << ",\"magentaStarPct\":" << AuditJsonNum(r.magentaStarPct)
     << ",\"greenStarPct\":" << AuditJsonNum(r.greenStarPct)
     << ",\"hardEdgePct\":" << AuditJsonNum(r.hardEdgePct)
     << ",\"colorSamples\":[";
  for (std::size_t i = 0; i < r.colorSamples.size(); ++i) {
    if (i > 0) os << ',';
    const auto& s = r.colorSamples[i];
    os << "{\"h\":" << AuditJsonNum(s.h)
       << ",\"s\":" << AuditJsonNum(s.s)
       << ",\"l\":" << AuditJsonNum(s.l)
       << ",\"x\":" << s.x
       << ",\"y\":" << s.y
       << ",\"nonPlanckian\":" << (s.nonPlanckian ? "true" : "false") << '}';
  }
  os << "],\"worstStars\":[";
  for (std::size_t i = 0; i < r.worstStars.size(); ++i) {
    if (i > 0) os << ',';
    const auto& w = r.worstStars[i];
    os << "{\"kind\":" << AuditJsonStr(w.kind)
       << ",\"x\":" << AuditJsonNum(w.x)
       << ",\"y\":" << AuditJsonNum(w.y)
       << ",\"fwhm\":" << AuditJsonNum(w.fwhm)
       << ",\"peak\":" << AuditJsonNum(w.peak)
       << ",\"localBgL\":" << AuditJsonNum(w.localBgL)
       << ",\"severity\":" << AuditJsonNum(w.severity)
       << ",\"darkRingDepth\":" << AuditJsonNum(w.darkRingDepth)
       << ",\"haloSat\":" << AuditJsonNum(w.haloSat)
       << ",\"fringeKind\":" << AuditJsonStr(w.fringeKind)
       << ",\"azimChromaStd\":" << AuditJsonNum(w.azimChromaStd)
       << ",\"clippedPx\":" << w.clippedPx
       << ",\"edgeRatio\":" << AuditJsonNum(w.edgeRatio)
       << ",\"radialL\":" << AuditJsonNumArray(w.radialL)
       << ",\"radialR\":" << AuditJsonNumArray(w.radialR)
       << ",\"radialG\":" << AuditJsonNumArray(w.radialG)
       << ",\"radialB\":" << AuditJsonNumArray(w.radialB) << '}';
  }
  os << "]}";
  return os.str();
}

}  // namespace bifrost
