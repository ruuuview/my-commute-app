// frontend/targets/MyCommuteWidget/DeliveryTrackView.swift
// SpringBoard-native transit card and Delivery Track progress bar.
// Delivery Architecture:
// Phase 0: Line Picker (Multi-line hubs)
// Phase 1: Approaching Platform (Train coming to your station)
// Phase 2: In-Transit (Your ride to next stop)
// Phase 3: Arrived Summary (Auto-dismissing)
// Zero stopwatches (08:24), zero countdown wall-clock ETAs on Journey cards, zero compass text (Rule 15).
// Disruption cards show a calm alert arrival clock (e.g. 18:58) on the bottom-left.

import SwiftUI
import ActivityKit
import AppIntents

public struct StatusBezelView: View {
  let severity: Int

  public init(severity: Int) {
    self.severity = severity
  }

  private var lensColor: Color {
    switch severity {
    case 2, 3:
      return Color(hex: 0xFF3B30) // Red (Severe Delays & Suspended)
    case 1:
      return Color(hex: 0xFFB000) // Amber (Minor Delays)
    default:
      return Color(hex: 0x30D158) // Green (Good Service)
    }
  }

  public var body: some View {
    ZStack {
      Circle()
        .fill(Color.white.opacity(0.08))
        .frame(width: 13, height: 13)
        .overlay(
          Circle()
            .stroke(Color.white.opacity(0.18), lineWidth: 1)
        )
      Circle()
        .fill(lensColor)
        .frame(width: 6, height: 6)
    }
  }
}

public struct DeliveryStatusIcon: View {
  let severity: Int

  public init(severity: Int) {
    self.severity = severity
  }

  public var body: some View {
    StatusBezelView(severity: severity)
  }
}

public struct WhiteDiscStatusIcon: View {
  let severityTier: Int
  let size: CGFloat

  public init(severityTier: Int, size: CGFloat = 24) {
    self.severityTier = severityTier
    self.size = size
  }

  private var iconName: String {
    switch severityTier {
    case 1:
      return "clock.fill"
    case 2:
      return "exclamationmark.triangle.fill"
    case 3:
      return "xmark"
    default:
      return "checkmark"
    }
  }

  private var iconColor: Color {
    switch severityTier {
    case 1:
      return Color(hex: 0xFFB000)
    case 2, 3:
      return Color(hex: 0xFF3B30)
    default:
      return Color(hex: 0x30D158)
    }
  }

  public var body: some View {
    ZStack {
      Circle()
        .fill(Color.white)
        .frame(width: size, height: size)

      if severityTier == 3 {
        Circle()
          .stroke(Color.black, lineWidth: size * 0.05)
          .frame(width: size, height: size)
      }

      Image(systemName: iconName)
        .font(.system(size: size * 0.45, weight: .black))
        .foregroundColor(iconColor)
    }
    .accessibilityHidden(true)
  }
}

public struct HighlightedRerouteChip: View {
  let lineId: String

  public init(lineId: String) {
    self.lineId = lineId
  }

  private var rerouteURL: URL? {
    let clean = lineId.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !clean.isEmpty else { return nil }
    let encoded = clean.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? clean
    return URL(string: "mycommute://reroute?line=\(encoded)")
  }

  @ViewBuilder
  public var body: some View {
    if let url = rerouteURL {
      Link(destination: url) {
        HStack(spacing: 5) {
          Image(systemName: "signpost.right.and.left.fill")
            .font(.system(size: 11, weight: .bold))
          Text("Reroute")
            .font(.system(size: 11.5, weight: .bold))
        }
        .foregroundColor(.black)
        .padding(.horizontal, 10)
        .padding(.vertical, 5)
        .background(Color.white)
        .clipShape(Capsule())
        .frame(minWidth: 44, minHeight: 44)
        .contentShape(Rectangle())
      }
      .fixedSize(horizontal: true, vertical: false)
      .padding(.vertical, -7)
      .accessibilityLabel("View Reroute")
    }
  }
}

public func disruptionSeverityColor(tier: Int) -> Color {
  tier >= 2 ? Color(hex: 0xFF3B30) : Color(hex: 0xFFB000)
}

public struct DisruptionStatusLabel: View {
  let state: MyCommuteLiveActivityAttributes.ContentState
  let iconSize: CGFloat

  public init(state: MyCommuteLiveActivityAttributes.ContentState, iconSize: CGFloat = 16) {
    self.state = state
    self.iconSize = iconSize
  }

  private var pillFill: Color {
    state.severityTier >= 2 ? Color(hex: 0xFF3B30).opacity(0.88) : Color(hex: 0xFFB000).opacity(0.92)
  }

  private var pillStroke: Color {
    state.severityTier >= 2 ? Color(hex: 0xFF6961).opacity(0.60) : Color(hex: 0xFFD666).opacity(0.60)
  }

  private var pillForeground: Color {
    state.severityTier >= 2 ? Color.white : Color.black
  }

  private var labelText: String {
    resolvedDisruptionHeadline(
      statusSeverity: state.statusSeverity,
      statusText: state.statusText,
      severityTier: state.severityTier
    )
  }

  public var body: some View {
    HStack(spacing: 6) {
      Text(labelText)
        .font(.system(size: 12, weight: .semibold))
        .foregroundColor(pillForeground)
        .lineLimit(1)
        .minimumScaleFactor(0.8)

      WhiteDiscStatusIcon(severityTier: state.severityTier, size: iconSize)
        .accessibilityHidden(true)
    }
    .padding(.leading, iconSize <= 16 ? 8 : 10)
    .padding(.trailing, 4)
    .padding(.vertical, 3)
    .background(pillFill, in: Capsule())
    .overlay(Capsule().stroke(pillStroke, lineWidth: 0.5))
    .layoutPriority(1)
  }
}

public struct DeliveryTrackView: View {
  let attributes: MyCommuteLiveActivityAttributes
  let state: MyCommuteLiveActivityAttributes.ContentState
  let lineId: String

  public init(attributes: MyCommuteLiveActivityAttributes, state: MyCommuteLiveActivityAttributes.ContentState, lineId: String? = nil) {
    self.attributes = attributes
    self.state = state
    self.lineId = lineId ?? attributes.lineId
  }

  public init(state: MyCommuteLiveActivityAttributes.ContentState, lineId: String) {
    self.attributes = MyCommuteLiveActivityAttributes(lineId: lineId)
    self.state = state
    self.lineId = lineId
  }

  public var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      content
    }
    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
  }

  @ViewBuilder
  private var content: some View {
    let isShushCard = attributes.cardKind == "shush" || (attributes.cardKind == nil && attributes.originStation.isEmpty && attributes.destinationStation.isEmpty)
    if isShushCard {
      disruptionView
    } else {
      // Journey Card: NEVER hijack the view! Train track stays visible during delays.
      switch state.phase {
      case "line_picker": linePickerView
      case "in_transit":  inTransitView
      case "approaching": approachingView
      case "arrived":     arrivedView
      default:            EmptyView()
      }
    }
  }

  private var rerouteURL: URL? {
    URL(string: "mycommute://reroute?line=\(lineId.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? lineId)")
  }

  // MARK: - Dedicated Disruption Takeover View (Severity Tier >= 2)
  // Single-column natural hierarchy:
  // Top row: Line Identity (AccentBar + ViewThatFits with lineDisplayName and lineShortCode) on left ── Spacer(minLength: 6) ── DisruptionStatusLabel(state: state, iconSize: 18) on right.
  // Middle: Real TfL cause (resolvedDisruptionCause) with lineLimit(6), .minimumScaleFactor(0.85), .truncationMode(.tail), fixedSize(horizontal: false, vertical: true).
  // Bottom row: Spacer() on left ── HighlightedRerouteChip(lineId: lineId) on bottom right.
  private var disruptionView: some View {
    VStack(alignment: .leading, spacing: 8) {
      // Top row: frosted header band with line accent bar + canonical name on left, DisruptionStatusLabel on right
      HStack(spacing: 8) {
        AccentBar(lineId: lineId, width: 4, height: 16)
          .accessibilityHidden(true)
        ViewThatFits(in: .horizontal) {
          Text(lineDisplayName)
            .font(.system(size: 15, weight: .bold))
            .foregroundColor(.white)
            .lineLimit(1)
          Text(lineShortCode)
            .font(.system(size: 15, weight: .bold))
            .foregroundColor(.white)
            .lineLimit(1)
        }
        Spacer(minLength: 6)
        DisruptionStatusLabel(state: state, iconSize: 18)
      }
      .padding(.horizontal, 10)
      .padding(.vertical, 6)
      .background(Color.white.opacity(0.08), in: RoundedRectangle(cornerRadius: 10))
      .overlay(
        RoundedRectangle(cornerRadius: 10)
          .stroke(Color.white.opacity(0.12), lineWidth: 0.5)
      )

      // Middle: Real TfL cause only — reason field first, zero fake fallback filler.
      if let cause = resolvedDisruptionCause, !cause.isEmpty {
        Text(cause)
          .font(.system(size: 12, weight: .medium))
          .foregroundColor(.white.opacity(0.92))
          .lineSpacing(1.5)
          .lineLimit(6)
          .minimumScaleFactor(0.85)
          .truncationMode(.tail)
          .fixedSize(horizontal: false, vertical: true)
      }

      // Bottom row: calm arrival clock on the left, reroute chip on the bottom right
      HStack {
        if let alertDate = alertArrivalDate {
          HStack(spacing: 4) {
            Image(systemName: "clock")
              .font(.system(size: 11, weight: .medium))
            Text(alertDate.formatted(date: .omitted, time: .shortened))
              .font(.system(size: 11.5, weight: .medium))
              .monospacedDigit()
          }
          .foregroundColor(.white.opacity(0.55))
          .accessibilityLabel("Alert arrived at \(alertDate.formatted(date: .omitted, time: .shortened))")
        }
        Spacer()
        HighlightedRerouteChip(lineId: lineId)
      }
    }
  }

  private var alertArrivalDate: Date? {
    let ts = state.etaTimestamp > 1_000_000_000 ? state.etaTimestamp : state.sessionStartTime
    return ts > 1_000_000_000 ? Date(timeIntervalSince1970: TimeInterval(ts)) : nil
  }

  private var resolvedDisruptionCause: String? {
    let headline = disruptionHeadline.lowercased().trimmingCharacters(in: .whitespacesAndNewlines)
    if let reason = state.reason, let cleaned = cleanDisruptionReason(reason) {
      if cleaned.lowercased().trimmingCharacters(in: .whitespacesAndNewlines) != headline {
        return cleaned
      }
    }
    if let raw = state.statusText.trimmingCharacters(in: .whitespacesAndNewlines) as String?,
       let cleaned = cleanDisruptionReason(raw) {
      if cleaned.lowercased().trimmingCharacters(in: .whitespacesAndNewlines) != headline {
        return cleaned
      }
    }
    return nil
  }

  // Widget StatusIcon parity (CommuteWidget.swift:639): minor = amber clock,
  // severe = red warning triangle, suspended = red X mark.
  func disruptionStatusIcon(for tier: Int) -> String {
    tier == 1 ? "clock.fill"
      : tier == 2 ? "exclamationmark.triangle.fill"
      : "xmark"
  }

  func disruptionStatusColor(for tier: Int) -> Color {
    tier == 1 ? Color(hex: 0xFFB000)
      : tier == 0 ? Color(hex: 0x30D158)
      : Color(hex: 0xFF3B30)
  }

  private var disruptionHeadline: String {
    resolvedDisruptionHeadline(
      statusSeverity: state.statusSeverity,
      statusText: state.statusText,
      severityTier: state.severityTier
    )
  }

  private var disruptionCauseText: String? {
    let raw = state.statusText.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !raw.isEmpty else { return nil }

    let headline = disruptionHeadline
    if raw.localizedCaseInsensitiveContains(headline) {
      if let range = raw.range(of: headline, options: .caseInsensitive) {
        var remainder = String(raw[range.upperBound...]).trimmingCharacters(in: .whitespacesAndNewlines)
        remainder = remainder.trimmingCharacters(in: CharacterSet(charactersIn: " -—:()"))
        if !remainder.isEmpty {
          return remainder
        }
      }
    }

    if raw.localizedCaseInsensitiveCompare(headline) != .orderedSame {
      return raw
    }

    // Zero fake fallback: if there is no distinct cause text, return nil
    return nil
  }

  private var lineDisplayName: String {
    let norm = lineId.lowercased().trimmingCharacters(in: .whitespacesAndNewlines)
    if norm == "dlr" { return "DLR" }
    if !state.lineName.isEmpty && state.lineName.lowercased() != "dlr" {
      return state.lineName
    }
    let map: [String: String] = [
      "bakerloo": "Bakerloo", "central": "Central", "circle": "Circle",
      "district": "District", "dlr": "DLR", "elizabeth": "Elizabeth",
      "hammersmith": "Hammersmith & City", "hammersmithcity": "Hammersmith & City",
      "hammersmith-city": "Hammersmith & City",
      "jubilee": "Jubilee", "metropolitan": "Metropolitan", "northern": "Northern",
      "piccadilly": "Piccadilly", "victoria": "Victoria",
      "waterlooandcity": "Waterloo & City", "waterloocity": "Waterloo & City",
      "waterloo-city": "Waterloo & City",
      "overground": "Overground", "liberty": "Liberty", "lioness": "Lioness",
      "mildmay": "Mildmay", "suffragette": "Suffragette", "weaver": "Weaver",
      "windrush": "Windrush"
    ]
    return map[norm] ?? lineId.capitalized
  }

  private var lineShortCode: String {
    let norm = lineId.lowercased().trimmingCharacters(in: .whitespacesAndNewlines)
    if norm == "dlr" { return "DLR" }
    let map: [String: String] = [
      "bakerloo": "BAK", "central": "CEN", "circle": "CIR",
      "district": "DIS", "dlr": "DLR", "elizabeth": "ELI",
      "hammersmith": "H&C", "hammersmithcity": "H&C", "hammersmith-city": "H&C",
      "jubilee": "JUB", "metropolitan": "MET", "northern": "NOR",
      "piccadilly": "PIC", "victoria": "VIC",
      "waterlooandcity": "W&C", "waterloocity": "W&C", "waterloo-city": "W&C",
      "overground": "OVER",
      "liberty": "LIB", "lioness": "LIO", "mildmay": "MLD",
      "suffragette": "SUF", "weaver": "WEA", "windrush": "WND"
    ]
    let name = attributes.lineName ?? state.lineName
    return map[norm] ?? String(name.prefix(4)).uppercased()
  }

  private static let strictQueryValueAllowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-"))

  private static func sanctionedQueryURL(base: String, key: String, value: String) -> URL? {
    let clean = value.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !clean.isEmpty,
          let encoded = clean.addingPercentEncoding(withAllowedCharacters: strictQueryValueAllowed) else {
      return nil
    }
    return URL(string: "\(base)?\(key)=\(encoded)")
  }

  // MARK: - Phase 0: Line Picker (Multi-Line Hub)
  private var linePickerView: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack(spacing: 6) {
        Circle()
          .fill(Color(hex: 0x007AFF))
          .frame(width: 8, height: 8)
        Text("\(state.currentStationName ?? "Station") · Choose Line")
          .font(.system(size: 13, weight: .bold))
          .foregroundColor(.white)
        Spacer()
      }

      if let lines = state.availableLines, !lines.isEmpty {
        ScrollView(.horizontal, showsIndicators: false) {
          HStack(spacing: 8) {
            ForEach(lines, id: \.self) { line in
              if #available(iOS 17.0, *) {
                Button(intent: SelectLineIntent(lineId: line)) {
                  lineChip(lineId: line)
                }
                .buttonStyle(.plain)
              } else if let lineURL = Self.sanctionedQueryURL(
                base: "mycommute://line-select",
                key: "line",
                value: line
              ) {
                Link(destination: lineURL) {
                  lineChip(lineId: line)
                }
              }
            }
          }
        }
      } else {
        HStack(spacing: 6) {
          ProgressView()
            .progressViewStyle(CircularProgressViewStyle(tint: .white))
            .scaleEffect(0.8)
          Text("Fetching departures…")
            .font(.system(size: 12, weight: .medium))
            .foregroundColor(.white.opacity(0.75))
        }
        .padding(.vertical, 4)
      }
    }
  }

  private func lineChip(lineId: String) -> some View {
    HStack(spacing: 6) {
      AccentBar(lineId: lineId, width: 4, height: 14)
      Text(lineId.capitalized)
        .font(.system(size: 12, weight: .bold))
        .foregroundColor(.white)
    }
    .padding(.horizontal, 10)
    .padding(.vertical, 6)
    .background(Color.white.opacity(0.12), in: Capsule())
    .overlay(Capsule().stroke(Color.white.opacity(0.18), lineWidth: 0.5))
  }

  // MARK: - Phase 1: Approaching Platform (Unified 4-Row Corridor Architecture)
  private var accentColor: Color {
    let normalized = lineId.lowercased().replacingOccurrences(of: "-", with: "")
    return normalized.contains("northern") ? .white : LineColor.color(for: lineId)
  }

  private func branchSuffix(_ branch: String?) -> String {
    guard let branch, !branch.isEmpty else { return "" }
    return " (\(branch))"
  }

  private var activeEndpoint: ApproachingEndpoint {
    if let endpoints = state.approachingEndpoints, !endpoints.isEmpty {
      if let selected = state.selectedEndpoint?.lowercased(), !selected.isEmpty {
        if let matched = endpoints.first(where: { ep in
          let label = "\(ep.destinationName)\(branchSuffix(ep.branchText))".lowercased()
          return label == selected || selected.contains(ep.destinationName.lowercased())
        }) {
          return matched
        }
      }
      return endpoints[0]
    }
    return ApproachingEndpoint(
      destinationName: state.destinationStationName ?? state.selectedEndpoint ?? "Destination",
      branchText: state.branchName,
      minutesToArrival: state.nextTrainMinutes,
      previousStationName: "Departed",
      remainingStationSequence: nil,
      stopsAway: state.nextTrainMinutes <= 1 ? 0 : 1,
      etaTimestamp: state.etaTimestamp
    )
  }

  private var stationDetailURL: URL {
    let sid = attributes.originStation.isEmpty ? (attributes.stationId ?? "") : attributes.originStation
    let sname = state.currentStationName ?? sid
    if !sid.isEmpty {
      let encId = sid.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? sid
      let encName = sname.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? sname
      if let url = URL(string: "mycommute://station-detail?stationId=\(encId)&stationName=\(encName)") {
        return url
      }
    }
    return URL(string: "mycommute://")!
  }

  @ViewBuilder
  private func endpointChipsRow(endpoints: [ApproachingEndpoint], overflowCount: Int) -> some View {
    let activeLabel = "\(activeEndpoint.destinationName)\(branchSuffix(activeEndpoint.branchText))"
    let firstRow = Array(endpoints.prefix(2))
    let secondRow = Array(endpoints.dropFirst(2).prefix(2))

    VStack(spacing: 4) {
      HStack(spacing: 6) {
        ForEach(firstRow, id: \.self) { ep in
          endpointChip(ep: ep, isSelected: "\(ep.destinationName)\(branchSuffix(ep.branchText))" == activeLabel)
        }
      }
      if !secondRow.isEmpty || overflowCount > 0 {
        HStack(spacing: 6) {
          ForEach(secondRow, id: \.self) { ep in
            endpointChip(ep: ep, isSelected: "\(ep.destinationName)\(branchSuffix(ep.branchText))" == activeLabel)
          }
          if overflowCount > 0 {
            Link(destination: stationDetailURL) {
              Text("+\(overflowCount) more")
                .font(.system(size: 10, weight: .semibold))
                .foregroundColor(.white.opacity(0.85))
                .lineLimit(1)
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .frame(maxWidth: .infinity)
                .background(Color.white.opacity(0.10), in: Capsule())
                .overlay(Capsule().stroke(Color.white.opacity(0.20), lineWidth: 0.5))
            }
          }
        }
      }
    }
  }

  @ViewBuilder
  private func endpointChip(ep: ApproachingEndpoint, isSelected: Bool) -> some View {
    let label = "\(ep.destinationName)\(branchSuffix(ep.branchText))"
    let eta = ep.minutesToArrival <= 0 ? "Due" : "\(ep.minutesToArrival)m"
    let chipContent = HStack(spacing: 4) {
      Text(label)
        .font(.system(size: 10, weight: isSelected ? .bold : .medium))
        .foregroundColor(.white)
        .lineLimit(1)
        .truncationMode(.tail)
      Text(eta)
        .font(.system(size: 10, weight: .bold))
        .foregroundColor(isSelected ? accentColor : .white.opacity(0.8))
        .fixedSize(horizontal: true, vertical: false)
    }
    .padding(.horizontal, 8)
    .padding(.vertical, 4)
    .frame(maxWidth: .infinity)
    .background(Color.white.opacity(isSelected ? 0.22 : 0.10), in: Capsule())
    .overlay(
      Capsule()
        .stroke(isSelected ? accentColor.opacity(0.75) : Color.white.opacity(0.18), lineWidth: 0.6)
    )

    if #available(iOS 17.0, *) {
      Button(intent: SwitchEndpointIntent(endpointName: label, lineId: lineId)) {
        chipContent
      }
      .buttonStyle(.plain)
    } else {
      chipContent
    }
  }

  private var approachingView: some View {
    let ep = activeEndpoint
    let mins = ep.minutesToArrival
    let etaCountdown = mins <= 0 ? "Due" : "\(mins) mins"
    let endpoints = state.approachingEndpoints ?? []
    let totalEndpoints = max(endpoints.count, state.availableEndpoints?.count ?? 0)
    let overflowCount = totalEndpoints > 4 ? max(0, totalEndpoints - endpoints.count) : 0

    return VStack(alignment: .leading, spacing: 6) {
      // Row 1: Destination on left, non-truncating ETA countdown on right (Guaranteed-fit)
      HStack(alignment: .firstTextBaseline) {
        Text("\(ep.destinationName)\(branchSuffix(ep.branchText))")
          .font(.system(size: 17, weight: .semibold))
          .foregroundColor(.white)
          .lineLimit(1)
          .truncationMode(.tail)

        Spacer(minLength: 8)

        Text(etaCountdown)
          .font(.system(size: 17, weight: .bold))
          .foregroundColor(accentColor)
          .fixedSize(horizontal: true, vertical: false)
      }

      // Row 2: 3.5pt Specular Line Color Bar + Line Name (Left-Aligned, No Indent)
      HStack(spacing: 5) {
        AccentBar(lineId: lineId, width: 3.5, height: 12)
        Text(state.lineName)
          .font(.system(size: 12, weight: .medium))
          .foregroundColor(.white.opacity(0.65))
        Spacer()
        statusPill
      }

      // Row 3: Tappable endpoint chips (1–4 endpoints, or top 3 + "+X more" -> Station Detail)
      if endpoints.count >= 2 {
        endpointChipsRow(endpoints: endpoints, overflowCount: overflowCount)
      } else {
        // Single-endpoint fallback: show corridor track
        corridorTrack(endpoint: ep)
      }

      // Row 4: Micro-Status (Stops count when track shown)
      if endpoints.count < 2 {
        HStack {
          if state.tunnelState == "held" {
            HStack(spacing: 5) {
              Circle()
                .fill(Color(hex: 0xFF9500))
                .frame(width: 6, height: 6)
              Text("Holding in tunnel · Awaiting signal")
                .font(.system(size: 11, weight: .semibold))
                .foregroundColor(.white.opacity(0.85))
            }
          } else {
            let stopsText: String = {
              if ep.stopsAway <= 1 {
                return "Arriving next"
              } else {
                return "\(ep.stopsAway) stops away"
              }
            }()
            Text(stopsText)
              .font(.system(size: 12, weight: .medium))
              .foregroundColor(.white.opacity(0.7))
          }

          Spacer()
        }
      }

      // Detour Alternative (if service is disrupted/escalated)
      detourSlot
    }
  }

  private func corridorTrack(endpoint: ApproachingEndpoint) -> some View {
    let prevStation = endpoint.previousStationName ?? "Departed"
    let targetStation = state.currentStationName ?? "Station"
    let seq = endpoint.remainingStationSequence ?? []
    let stopsAway = endpoint.stopsAway

    return HStack(spacing: 6) {
      // 1. Departed station (truncates first)
      Text(prevStation)
        .font(.system(size: 10, weight: .medium))
        .foregroundColor(.white.opacity(0.55))
        .lineLimit(1)
        .truncationMode(.tail)
        .frame(maxWidth: 95, alignment: .leading)

      // 2. Center Track: line + train SF Symbol + intermediate nodes
      GeometryReader { geo in
        let width = geo.size.width
        ZStack(alignment: .leading) {
          // Base track line
          Capsule()
            .fill(Color.white.opacity(0.20))
            .frame(height: 3)

          // Traveled progress segment
          let progressRatio: CGFloat = stopsAway <= 0 ? 0.70 : 0.35
          Capsule()
            .fill(LineColor.specularColor(for: lineId).opacity(0.75))
            .frame(width: max(4, width * progressRatio), height: 3)

          // Intermediate station node / ellipsis
          if stopsAway == 1, let midStation = seq.first {
            HStack(spacing: 2) {
              Circle()
                .fill(Color.white.opacity(0.8))
                .frame(width: 4, height: 4)
              Text(midStation)
                .font(.system(size: 9, weight: .semibold))
                .foregroundColor(.white.opacity(0.75))
                .lineLimit(1)
                .truncationMode(.tail)
            }
            .offset(x: width * 0.50)
          } else if stopsAway >= 2, let nextCall = seq.first {
            HStack(spacing: 2) {
              Circle()
                .fill(Color.white.opacity(0.8))
                .frame(width: 4, height: 4)
              Text(nextCall)
                .font(.system(size: 9, weight: .semibold))
                .foregroundColor(.white.opacity(0.75))
                .lineLimit(1)
                .truncationMode(.tail)
              Text("•••")
                .font(.system(size: 8, weight: .bold))
                .foregroundColor(.white.opacity(0.5))
            }
            .offset(x: width * 0.40)
          }

          // Native Train SF Symbol
          Image(systemName: "tram.fill")
            .font(.system(size: 10))
            .foregroundColor(LineColor.specularColor(for: lineId))
            .padding(3)
            .background(Color.black.opacity(0.7), in: Circle())
            .overlay(Circle().stroke(Color.white.opacity(0.25), lineWidth: 0.5))
            .offset(x: max(0, min(width - 16, width * progressRatio - 8)))
        }
      }
      .frame(height: 16)

      // 3. Target Station (never truncates)
      HStack(spacing: 2) {
        Text(targetStation)
          .font(.system(size: 11, weight: .bold))
          .foregroundColor(.white)
          .lineLimit(1)
        Image(systemName: "flag.checkered")
          .font(.system(size: 10, weight: .semibold))
          .foregroundColor(.white.opacity(0.9))
      }
      .fixedSize(horizontal: true, vertical: false)
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(synthesizedAccessibilityLabel(endpoint: endpoint, prevStation: prevStation, targetStation: targetStation, seq: seq, stopsAway: stopsAway))
  }

  private func synthesizedAccessibilityLabel(endpoint: ApproachingEndpoint, prevStation: String, targetStation: String, seq: [String], stopsAway: Int) -> String {
    let minText = endpoint.minutesToArrival <= 0 ? "due now" : "\(endpoint.minutesToArrival) minutes away"
    if stopsAway <= 0 {
      return "\(state.lineName) train to \(endpoint.destinationName), arriving next at \(targetStation), \(minText)"
    } else if stopsAway == 1, let mid = seq.first {
      return "\(state.lineName) train to \(endpoint.destinationName), between \(prevStation) and \(mid), 1 stop from \(targetStation), \(minText)"
    } else {
      let stopsList = seq.joined(separator: ", ")
      return "\(state.lineName) train to \(endpoint.destinationName), departing \(prevStation), \(stopsAway) stops from \(targetStation), calling at \(stopsList), \(minText)"
    }
  }

  @ViewBuilder
  private var statusPill: some View {
    if state.severityTier >= 1 {
      let severity = state.severityTier
      let text = disruptionHeadline
      let color: Color = severity >= 2 ? Color(hex: 0xFF3B30) : Color(hex: 0xFFB000)
      Text(text)
        .font(.system(size: 11, weight: .semibold))
        .lineLimit(1)
        .fixedSize(horizontal: true, vertical: false)
        .foregroundColor(color)
        .padding(.horizontal, 6)
        .padding(.vertical, 2)
        .background(color.opacity(0.18), in: RoundedRectangle(cornerRadius: 4))
    }
  }

  // MARK: - Phase 2: In-Transit (Your Ride to Next Stop)
  private var inTransitView: some View {
    let nextStation = state.nextStationName ?? "Next Stop"
    let nextMins = state.nextStationEtaMinutes ?? 2
    let dest = state.destinationStationName ?? state.selectedEndpoint ?? "Destination"
    let branchSuffix = (state.branchName != nil && !state.branchName!.isEmpty) ? " (\(state.branchName!))" : ""
    let minText = nextMins <= 0 ? "Due" : "\(nextMins)m"

    return VStack(alignment: .leading, spacing: 8) {
      // Row 1: Destination and Next Stop ETA
      HStack(alignment: .firstTextBaseline) {
        Text("To \(dest)\(branchSuffix)")
          .font(.system(size: 18, weight: .bold))
          .foregroundColor(.white)
          .lineLimit(1)
          .truncationMode(.tail)

        Spacer()

        Text(minText)
          .font(.system(size: 24, weight: .bold))
          .monospacedDigit()
          .foregroundColor(nextMins <= 0 ? Color(hex: 0x30D158) : .white)
      }

      // Row 2: 3.5pt Line Bar + Line Name
      HStack(spacing: 5) {
        AccentBar(lineId: lineId, width: 3.5, height: 12)
        Text(state.lineName)
          .font(.system(size: 12, weight: .medium))
          .foregroundColor(.white.opacity(0.65))
        Spacer()
      }

      // Row 3: Rider Transit Track
      HStack(spacing: 6) {
        Text(state.currentStationName ?? "Departed")
          .font(.system(size: 10, weight: .medium))
          .foregroundColor(.white.opacity(0.55))
          .lineLimit(1)
          .truncationMode(.tail)
          .frame(maxWidth: 95, alignment: .leading)

        GeometryReader { geo in
          let width = geo.size.width
          ZStack(alignment: .leading) {
            Capsule()
              .fill(Color.white.opacity(0.20))
              .frame(height: 3)

            let progressRatio: CGFloat = min(1.0, max(0.15, CGFloat(state.progress)))
            Capsule()
              .fill(LineColor.specularColor(for: lineId).opacity(0.75))
              .frame(width: max(4, width * progressRatio), height: 3)

            Image(systemName: "tram.fill")
              .font(.system(size: 10))
              .foregroundColor(LineColor.specularColor(for: lineId))
              .padding(3)
              .background(Color.black.opacity(0.7), in: Circle())
              .overlay(Circle().stroke(Color.white.opacity(0.25), lineWidth: 0.5))
              .offset(x: max(0, min(width - 16, width * progressRatio - 8)))
          }
        }
        .frame(height: 16)

        HStack(spacing: 2) {
          Text(nextStation)
            .font(.system(size: 11, weight: .bold))
            .foregroundColor(.white)
            .lineLimit(1)
          Image(systemName: "flag.checkered")
            .font(.system(size: 10, weight: .semibold))
            .foregroundColor(.white.opacity(0.9))
        }
        .fixedSize(horizontal: true, vertical: false)
      }

      // Row 4: Status and micro info
      HStack {
        if state.isOfflineMode {
          let nowUnix = Int(Date().timeIntervalSince1970)
          let elapsedSec = max(0, nowUnix - state.sessionStartTime)
          let elapsedMins = max(1, elapsedSec / 60)
          Text("In Transit · \(elapsedMins)m elapsed")
            .font(.system(size: 12, weight: .medium))
            .foregroundColor(.white.opacity(0.7))
        } else {
          Text("Next stop: \(nextStation)")
            .font(.system(size: 12, weight: .medium))
            .foregroundColor(.white.opacity(0.7))
        }

        Spacer()

        statusPill
      }

      detourSlot
    }
  }

  // MARK: - Phase 3: Arrived Summary
  private var arrivedView: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 6) {
        Image(systemName: "checkmark.circle.fill")
          .font(.system(size: 14, weight: .bold))
          .foregroundColor(Color(hex: 0x30D158))
        Text("Arrived · \(state.destinationStationName ?? state.lineName)")
          .font(.system(size: 14, weight: .bold))
          .foregroundColor(.white)
        Spacer()
      }

      Text("Commute completed. Auto-dismissing on exit.")
        .font(.system(size: 11))
        .foregroundColor(.white.opacity(0.7))
    }
  }

  // MARK: - Reroute Slot (truthful action during disruption)
  //
  // Zero-Fabrication Invariant: the previous fabricated detour guess
  // ("<Line> Line alternative (+Xm)" Text and the SwitchCommuteRouteIntent
  // button built on it) is removed — detourLine/detourMinutes were invented,
  // never verified journey-planner results. Until real detour data exists, the
  // only truthful action is deep-linking into the in-app reroute flow.
  // Property name kept as `detourSlot` so the three existing call sites
  // (disruptionView, inTransitView, approachingView) are unchanged; it now
  // renders solely on `state.isEscalated`.
  @ViewBuilder
  private var detourSlot: some View {
    if (state.severityTier >= 2 || state.isEscalated) && !lineId.isEmpty,
       let rerouteDestination = Self.sanctionedQueryURL(
         base: "mycommute://reroute",
         key: "line",
         value: lineId
       ) {
      Link(destination: rerouteDestination) {
        HStack(spacing: 6) {
          Image(systemName: "signpost.right.and.left.fill").font(.system(size: 13, weight: .semibold))
          Text("View Reroute").font(.system(size: 13, weight: .semibold))
        }
        .foregroundStyle(.white)
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .background(Color.white.opacity(0.15))
        .clipShape(Capsule())
      }
    }
  }

}

// MARK: - Deterministic Cause Cleaner (Zero-Fabrication Invariant)
/// Normalizes raw TfL disruption sentences into crisp cause phrases:
/// Cleans and formats authentic TfL disruption reasons for Live Activity and Dynamic Island display:
/// - Strips redundant line prefixes: "Bakerloo Line: ", "Docklands Light Railway: ", "DLR: "
/// - Strips redundant leading status headlines when followed by separator/parentheses (e.g. "Part Closure (No service...)" -> "No service...")
/// - Preserves full authentic route bounds, closed stations, and times (does NOT strip "due to" and does NOT cut at the first period)
/// - Enforces maximum budget of 340 characters, preferring a clean sentence boundary
public func cleanDisruptionReason(_ raw: String, max: Int = 340) -> String? {
  var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
  guard !s.isEmpty else { return nil }

  if let c = s.range(of: #"^(?:[A-Za-z0-9 &\-]+ (?:line|railway|service)|docklands\s+light\s+railway|dlr|london\s+overground|overground)\s*[:-]\s*"#, options: [.regularExpression, .caseInsensitive]) {
    s.removeSubrange(c)
  }

  let headlines = [
    "severe delays", "minor delays", "suspended", "part suspended",
    "part closure", "part closed", "planned closure", "special service", "reduced service",
    "good service", "service closed", "closed", "closure"
  ]

  // If the body starts with the status headline followed by separator or parentheses, strip the redundant wrapper
  for sep in [" (", " - ", " — ", ": "] {
    for h in headlines {
      let prefix = h + sep
      if s.lowercased().hasPrefix(prefix) {
        var remainder = String(s.dropFirst(prefix.count)).trimmingCharacters(in: .whitespacesAndNewlines)
        if remainder.hasSuffix(")") {
          remainder = String(remainder.dropLast()).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if !remainder.isEmpty && !headlines.contains(remainder.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: " -—:().,"))) {
          s = remainder
          break
        }
      }
    }
  }

  // Strip accidental outer parentheses or quotes
  if s.hasPrefix("(") && s.hasSuffix(")") {
    s = String(s.dropFirst().dropLast()).trimmingCharacters(in: .whitespacesAndNewlines)
  }

  s = s.trimmingCharacters(in: .whitespacesAndNewlines)
  s = s.trimmingCharacters(in: CharacterSet(charactersIn: " -—:()"))
  guard let f = s.first else { return nil }

  let strippedRaw = raw.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: " -—:().,"))
  let strippedS = s.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: " -—:().,"))

  if headlines.contains(raw.lowercased()) ||
     headlines.contains(strippedRaw) ||
     headlines.contains(strippedS) {
    return nil
  }

  s = f.uppercased() + s.dropFirst()
  if s.count > max {
    let trimmed = String(s.prefix(max))
    if let lastSentence = trimmed.range(of: ". ", options: .backwards) {
      let sentenceLength = trimmed.distance(from: trimmed.startIndex, to: lastSentence.upperBound)
      if sentenceLength >= 120 {
        let sentence = trimmed[..<lastSentence.upperBound].trimmingCharacters(in: .whitespacesAndNewlines)
        if !sentence.isEmpty {
          return sentence
        }
      }
    }
    if let lastSpace = trimmed.lastIndex(of: " ") {
      let cut = String(trimmed[..<lastSpace]).trimmingCharacters(in: CharacterSet(charactersIn: " ,.;:-—("))
      s = cut + "…"
    } else {
      s = trimmed.trimmingCharacters(in: CharacterSet(charactersIn: " ,.;:-—(")) + "…"
    }
  }
  return s
}

public func resolvedDisruptionHeadline(statusSeverity: String, statusText: String, severityTier: Int) -> String {
  let rawText = statusText.trimmingCharacters(in: .whitespacesAndNewlines)
  let rawSeverity = statusSeverity.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()

  // 1. Direct specific severity matches
  if rawSeverity == "part_closure" { return "Part Closure" }
  if rawSeverity == "planned_closure" { return "Planned Closure" }
  if rawSeverity == "part_suspended" { return "Part Suspended" }
  if rawSeverity == "severe_delays" { return "Severe Delays" }
  if rawSeverity == "minor_delays" { return "Minor Delays" }
  if rawSeverity == "reduced_service" { return "Reduced Service" }
  if rawSeverity == "special_service" { return "Special Service" }
  if rawSeverity == "good" || rawSeverity == "normal" { return "Good Service" }

  // 2. Check if statusText starts with or contains authentic specific descriptions
  // (Prevents generic "suspended" from shadowing an authentic "Part Closure" in statusText)
  let lowerText = rawText.lowercased()
  if lowerText.starts(with: "part closure") || lowerText.contains("part closure") ||
     lowerText.starts(with: "part closed") || lowerText.contains("part closed") {
    return "Part Closure"
  }
  if lowerText.starts(with: "planned closure") || lowerText.contains("planned closure") {
    return "Planned Closure"
  }
  if lowerText.starts(with: "part suspended") || lowerText.contains("part suspended") {
    return "Part Suspended"
  }
  if lowerText.starts(with: "severe delays") || lowerText.contains("severe delays") {
    return "Severe Delays"
  }
  if lowerText.starts(with: "minor delays") || lowerText.contains("minor delays") {
    return "Minor Delays"
  }
  if lowerText.starts(with: "reduced service") || lowerText.contains("reduced service") {
    return "Reduced Service"
  }
  if lowerText.starts(with: "special service") || lowerText.contains("special service") {
    return "Special Service"
  }
  if lowerText.starts(with: "good service") || lowerText == "good" {
    return "Good Service"
  }

  // 3. Fall back to rawSeverity if suspended or other
  if rawSeverity == "suspended" || lowerText.contains("suspended") {
    return "Suspended"
  }
  if rawSeverity == "closed" || lowerText.contains("closed") {
    return "Closed"
  }

  // 4. Extract prefix before separators in statusText
  for separator in [" — ", " - ", ": ", " ("] {
    if let sepRange = rawText.range(of: separator) {
      let candidate = String(rawText[..<sepRange.lowerBound]).trimmingCharacters(in: .whitespacesAndNewlines)
      if !candidate.isEmpty { return candidate }
    }
  }

  if !rawText.isEmpty && rawSeverity != "good" && rawSeverity != "normal" {
    return rawText
  }

  return severityTier == 3 ? "Suspended" : severityTier == 1 ? "Minor Delays" : severityTier == 0 ? "Good Service" : "Severe Delays"
}

// MARK: - Dedicated Disruption Bottom View for Dynamic Island Expanded
public struct DisruptionExpandedBottomView: View {
  let state: MyCommuteLiveActivityAttributes.ContentState
  let lineId: String

  public init(state: MyCommuteLiveActivityAttributes.ContentState, lineId: String) {
    self.state = state
    self.lineId = lineId
  }

  private var disruptionHeadline: String {
    resolvedDisruptionHeadline(
      statusSeverity: state.statusSeverity,
      statusText: state.statusText,
      severityTier: state.severityTier
    )
  }

  private var resolvedDisruptionCause: String? {
    let headline = disruptionHeadline.lowercased().trimmingCharacters(in: .whitespacesAndNewlines)
    if let reason = state.reason, let cleaned = cleanDisruptionReason(reason) {
      if cleaned.lowercased().trimmingCharacters(in: .whitespacesAndNewlines) != headline {
        return cleaned
      }
    }
    if let raw = state.statusText.trimmingCharacters(in: .whitespacesAndNewlines) as String?,
       let cleaned = cleanDisruptionReason(raw) {
      if cleaned.lowercased().trimmingCharacters(in: .whitespacesAndNewlines) != headline {
        return cleaned
      }
    }
    return nil
  }

  private var alertArrivalDate: Date? {
    let ts = state.etaTimestamp > 1_000_000_000 ? state.etaTimestamp : state.sessionStartTime
    return ts > 1_000_000_000 ? Date(timeIntervalSince1970: TimeInterval(ts)) : nil
  }

  public var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      // Middle: Real TfL cause text matching Lock Screen Shush card
      if let cause = resolvedDisruptionCause, !cause.isEmpty {
        Text(cause)
          .font(.system(size: 12, weight: .medium))
          .foregroundColor(.white.opacity(0.92))
          .lineSpacing(1.5)
          .lineLimit(6)
          .minimumScaleFactor(0.85)
          .truncationMode(.tail)
          .fixedSize(horizontal: false, vertical: true)
      }

      // Bottom row: calm arrival clock on the left, reroute chip on the bottom right
      HStack {
        if let alertDate = alertArrivalDate {
          HStack(spacing: 4) {
            Image(systemName: "clock")
              .font(.system(size: 11, weight: .medium))
            Text(alertDate.formatted(date: .omitted, time: .shortened))
              .font(.system(size: 11.5, weight: .medium))
              .monospacedDigit()
          }
          .foregroundColor(.white.opacity(0.55))
          .accessibilityLabel("Alert arrived at \(alertDate.formatted(date: .omitted, time: .shortened))")
        }
        Spacer()
        HighlightedRerouteChip(lineId: lineId)
      }
    }
  }
}
