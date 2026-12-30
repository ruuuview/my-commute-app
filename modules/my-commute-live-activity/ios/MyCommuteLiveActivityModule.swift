import ExpoModulesCore
import ActivityKit
import WidgetKit
import UserNotifications
import UIKit

// MARK: - Bridge module (Expo Modules Core)
//
// This module is the single writer of the Live Activity on iOS.
// Supports:
// - ActivityKit Live Activity lifecycle (start, update, end)
// - Singleton enforcement (cancelling any prior activity before starting a new one)
// - Dual-token push registration (Push-to-Start on iOS 17.2+, Live Activity pushTokenUpdates)
// - App Group cache mirroring for the Widget Extension process
// - Time-Sensitive notification permission queries

public class MyCommuteLiveActivityModule: Module {
  private let appGroupId = "group.com.mycommute.app"
  private let mirrorFileName = "live-activity-mirror.json"
  private let stateLock = NSLock()
  private var pushToStartTask: Task<Void, Never>?
  private var activityUpdatesTask: Task<Void, Never>?
  // Startup race fix: caches the most recent Push-to-Start token (hex string)
  // so JS can recover it via getPushToStartToken even if the token was emitted
  // before the JS listener attached.
  private var cachedPushToStartToken: String?
  private var cachedLiveActivityTokens: [String: [String: String]] = [:]
  private var observedTokenTasks: [String: Task<Void, Never>] = [:]
  private var supersededActivityIds: Set<String> = []
  private var activitySeenSeq: [String: Int] = [:]
  private var nextActivitySeq: Int = 0
  private var isObservingActivityUpdates: Bool = false
  private var pendingActivityUpdateEvents: [[String: Any]] = []

  // MARK: - Early Push-to-Start Activity Token Observer (Pre-RN Singleton)

  private static let sharedAppGroupId = "group.com.mycommute.app"
  private static let allowedTokenUploadHosts: Set<String> = ["api.ruuuview.com"]
  private static let defaultTokenUploadURLString = "https://api.ruuuview.com/api/devices/tokens"
  private static let earlyObserverLock = NSLock()
  private static var earlyActivityUpdatesTask: Task<Void, Never>?
  private static var earlyObservedTokenTasks: [String: Task<Void, Never>] = [:]
  private static var earlyUploadedTokens: [String: String] = [:]

  /// Retained singleton observer started from AppDelegate before React Native finishes booting.
  /// Uploads `.token` Live Activity push tokens directly to `https://api.ruuuview.com/api/devices/tokens`
  /// using cached App Group `deviceUserId` / `deviceApiKey` credentials.
  /// Note: ActivityKit does not expose `Activity.pushType` on `Activity<Attributes>` (and `PushType`
  /// is a struct, not an enum); iOS 18+ `.channel` activities started without `input-push-token`
  /// emit no per-card token from `pushTokenUpdates`, so empty tokens are ignored without uploading.
  @available(iOS 17.2, *)
  public static func startEarlyActivityTokenObserverIfNeeded() {
    earlyObserverLock.lock()
    if earlyActivityUpdatesTask != nil {
      earlyObserverLock.unlock()
      return
    }
    let task = Task {
      reconcileShushDisruptionActivitiesEarly()
      for activity in Activity<MyCommuteLiveActivityAttributes>.activities {
        observeEarlyTokenUpdates(for: activity)
      }
      for await activity in Activity<MyCommuteLiveActivityAttributes>.activityUpdates {
        if Task.isCancelled { return }
        if isShushDisruptionActivity(activity) {
          reconcileShushDisruptionActivitiesEarly(incoming: activity)
        }
        observeEarlyTokenUpdates(for: activity)
      }
    }
    earlyActivityUpdatesTask = task
    earlyObserverLock.unlock()
  }

  @available(iOS 17.2, *)
  private static func observeEarlyTokenUpdates(for activity: Activity<MyCommuteLiveActivityAttributes>) {
    let activityId = activity.id
    let journeyId = activity.attributes.journeyId
    if journeyId.hasPrefix("preview_") {
      return
    }
    if activity.activityState == .ended || activity.activityState == .dismissed {
      earlyObserverLock.lock()
      let old = earlyObservedTokenTasks.removeValue(forKey: activityId)
      earlyUploadedTokens.removeValue(forKey: activityId)
      earlyObserverLock.unlock()
      old?.cancel()
      return
    }

    earlyObserverLock.lock()
    if earlyObservedTokenTasks[activityId] != nil {
      earlyObserverLock.unlock()
      return
    }
    let initialTokenHex = activity.pushToken.map { data in
      data.map { String(format: "%02x", $0) }.joined()
    }
    let task = Task {
      if let initialTokenHex, !initialTokenHex.isEmpty {
        uploadLiveActivityTokenEarly(activityId: activityId, journeyId: journeyId, token: initialTokenHex)
      }
      for await tokenData in activity.pushTokenUpdates {
        if Task.isCancelled { return }
        if activity.activityState == .ended || activity.activityState == .dismissed {
          earlyObserverLock.lock()
          earlyObservedTokenTasks.removeValue(forKey: activityId)
          earlyUploadedTokens.removeValue(forKey: activityId)
          earlyObserverLock.unlock()
          return
        }
        let tokenStr = tokenData.map { String(format: "%02x", $0) }.joined()
        guard !tokenStr.isEmpty else { continue }
        uploadLiveActivityTokenEarly(activityId: activityId, journeyId: journeyId, token: tokenStr)
      }
    }
    earlyObservedTokenTasks[activityId] = task
    earlyObserverLock.unlock()
  }

  private static func validatedTokenUploadURL(from defaults: UserDefaults) -> URL? {
    if let rawBase = defaults.string(forKey: "backendApiUrl")?.trimmingCharacters(in: .whitespacesAndNewlines),
       !rawBase.isEmpty {
      guard let parsed = URLComponents(string: rawBase),
            parsed.scheme?.lowercased() == "https",
            let host = parsed.host?.lowercased(),
            allowedTokenUploadHosts.contains(host),
            parsed.user == nil,
            parsed.password == nil,
            parsed.port == nil || parsed.port == 443 else {
        return nil
      }
      var clean = URLComponents()
      clean.scheme = "https"
      clean.host = host
      clean.path = "/api/devices/tokens"
      return clean.url
    }
    return URL(string: defaultTokenUploadURLString)
  }

  private static func isValidHexApnsToken(_ token: String) -> Bool {
    guard token.count >= 64 && token.count <= 256 else { return false }
    return token.unicodeScalars.allSatisfy { scalar in
      (scalar.value >= 48 && scalar.value <= 57) ||
      (scalar.value >= 65 && scalar.value <= 70) ||
      (scalar.value >= 97 && scalar.value <= 102)
    }
  }

  @available(iOS 17.2, *)
  private static func reconcileShushDisruptionActivitiesEarly(
    incoming: Activity<MyCommuteLiveActivityAttributes>? = nil
  ) {
    var byId: [String: Activity<MyCommuteLiveActivityAttributes>] = [:]
    for act in Activity<MyCommuteLiveActivityAttributes>.activities {
      byId[act.id] = act
    }
    if let incoming = incoming {
      byId[incoming.id] = incoming
    }

    var shushByLine: [String: [Activity<MyCommuteLiveActivityAttributes>]] = [:]
    for act in byId.values {
      guard isShushDisruptionActivity(act) else { continue }
      guard act.activityState != .ended && act.activityState != .dismissed else { continue }
      let normLineId = normalizeLineId(act.attributes.lineId)
      guard !normLineId.isEmpty else { continue }
      shushByLine[normLineId, default: []].append(act)
    }

    for (_, group) in shushByLine where group.count > 1 {
      guard let kept = group.max(by: { a, b in
        let tsA = max(a.content.state.sessionStartTime, a.content.state.etaTimestamp)
        let tsB = max(b.content.state.sessionStartTime, b.content.state.etaTimestamp)
        if tsA != tsB { return tsA < tsB }
        return a.id < b.id
      }) else { continue }

      for old in group where old.id != kept.id {
        earlyObserverLock.lock()
        let oldTask = earlyObservedTokenTasks.removeValue(forKey: old.id)
        earlyUploadedTokens.removeValue(forKey: old.id)
        earlyObserverLock.unlock()
        oldTask?.cancel()
        Task {
          await old.end(nil, dismissalPolicy: .immediate)
        }
      }
    }
  }

  public static func persistDeviceCredentials(apiUrl: String?, userId: String?, apiKey: String?) {
    guard let defaults = UserDefaults(suiteName: sharedAppGroupId) else { return }
    var updated = false
    if let rawUrl = apiUrl?.trimmingCharacters(in: .whitespacesAndNewlines),
       !rawUrl.isEmpty,
       let parsed = URLComponents(string: rawUrl),
       parsed.scheme?.lowercased() == "https",
       let host = parsed.host?.lowercased(),
       allowedTokenUploadHosts.contains(host),
       parsed.user == nil,
       parsed.password == nil,
       parsed.port == nil || parsed.port == 443 {
      defaults.set(rawUrl, forKey: "backendApiUrl")
      updated = true
    }
    if let cleanUserId = userId?.trimmingCharacters(in: .whitespacesAndNewlines), !cleanUserId.isEmpty {
      defaults.set(cleanUserId, forKey: "deviceUserId")
      updated = true
    }
    if let cleanApiKey = apiKey?.trimmingCharacters(in: .whitespacesAndNewlines), !cleanApiKey.isEmpty {
      defaults.set(cleanApiKey, forKey: "deviceApiKey")
      updated = true
    }
    if updated {
      defaults.synchronize()
    }
  }

  private static func uploadLiveActivityTokenEarly(activityId: String, journeyId: String, token: String) {
    guard isValidHexApnsToken(token) else { return }
    guard let defaults = UserDefaults(suiteName: sharedAppGroupId),
          let userId = defaults.string(forKey: "deviceUserId")?.trimmingCharacters(in: .whitespacesAndNewlines),
          !userId.isEmpty,
          let apiKey = defaults.string(forKey: "deviceApiKey")?.trimmingCharacters(in: .whitespacesAndNewlines),
          !apiKey.isEmpty,
          let url = validatedTokenUploadURL(from: defaults) else {
      return
    }

    earlyObserverLock.lock()
    if earlyUploadedTokens[activityId] == token {
      earlyObserverLock.unlock()
      return
    }
    earlyUploadedTokens[activityId] = token
    earlyObserverLock.unlock()

    var body: [String: Any] = [
      "userId": userId,
      "tokenType": "liveActivity",
      "token": token,
      "journeyId": journeyId,
      "activityId": activityId
    ]
    let majorVersion = ProcessInfo.processInfo.operatingSystemVersion.majorVersion
    if majorVersion >= 15 && majorVersion <= 99 {
      body["iosMajorVersion"] = majorVersion
    }

    guard let httpBody = try? JSONSerialization.data(withJSONObject: body) else {
      earlyObserverLock.lock()
      if earlyUploadedTokens[activityId] == token {
        earlyUploadedTokens.removeValue(forKey: activityId)
      }
      earlyObserverLock.unlock()
      return
    }

    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.timeoutInterval = 15
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue(userId, forHTTPHeaderField: "x-user-id")
    request.setValue(apiKey, forHTTPHeaderField: "x-api-key")
    request.httpBody = httpBody

    URLSession.shared.dataTask(with: request) { _, response, error in
      let statusCode = (response as? HTTPURLResponse)?.statusCode ?? 0
      if error != nil || statusCode < 200 || statusCode >= 300 {
        earlyObserverLock.lock()
        if earlyUploadedTokens[activityId] == token {
          earlyUploadedTokens.removeValue(forKey: activityId)
        }
        earlyObserverLock.unlock()
      }
    }.resume()
  }

  public func definition() -> ModuleDefinition {
    Name("MyCommuteLiveActivityModule")

    Events("onActivityUpdate", "onPushToStartTokenUpdate", "onLiveActivityPushTokenUpdate")

    OnStartObserving("onActivityUpdate") {
      self.startObservingActivityUpdateEventsAndDrain()
    }

    OnStopObserving("onActivityUpdate") {
      self.stopObservingActivityUpdateEvents()
    }

    OnCreate {
      self.startPushToStartObservation()
      self.startActivityUpdatesObservation()
      self.registerNotificationCategories()
    }

    OnDestroy {
      self.cancelAllObservations()
    }

    AsyncFunction("startCommuteActivity") { (payload: [String: Any]) -> String? in
      guard #available(iOS 16.2, *) else { return nil }
      guard ActivityAuthorizationInfo().areActivitiesEnabled else { return nil }

      // 1. Station/line-scoped enforce:
      //    - preview_* retires only old preview_* cards
      //    - journey retires only matching station/journey cards (other stations survive)
      //    - Shush disruption retires only remote Shush cards for the same line
      let cardKind = payload["cardKind"] as? String
      let payloadLineId = payload["lineId"] as? String ?? ""
      let journeyId = payload["journeyId"] as? String ?? "j_\(Int(Date().timeIntervalSince1970))"
      let originStation = payload["originStation"] as? String ?? (payload["stationId"] as? String ?? "")
      let destinationStation = payload["destinationStation"] as? String ?? ""
      let lineId = payloadLineId
      let lineName = payload["lineName"] as? String ?? ""
      let isShushPayload = cardKind == "shush"
      let isPreviewPayload = journeyId.hasPrefix("preview_")
      let targetStation = !originStation.isEmpty ? originStation : (payload["stationId"] as? String ?? "")

      let existingActivities = Activity<MyCommuteLiveActivityAttributes>.activities
      for oldActivity in existingActivities {
        let sameCardFamily: Bool
        if isPreviewPayload {
          sameCardFamily = oldActivity.attributes.journeyId.hasPrefix("preview_")
        } else if cardKind == "journey" || !isShushPayload {
          let isRemoteJourney = !Self.isShushDisruptionActivity(oldActivity)
            && !oldActivity.attributes.journeyId.hasPrefix("preview_")
          let oldStation = !(oldActivity.attributes.stationId ?? "").isEmpty
            ? (oldActivity.attributes.stationId ?? "")
            : oldActivity.attributes.originStation
          let matchesJourney = oldActivity.attributes.journeyId == journeyId
          let matchesStation = !targetStation.isEmpty
            ? (oldActivity.attributes.stationId == targetStation || oldActivity.attributes.originStation == targetStation)
            : oldStation.isEmpty
          sameCardFamily = isRemoteJourney && (matchesJourney || matchesStation)
        } else {
          sameCardFamily = Self.isShushDisruptionActivity(oldActivity)
            && !oldActivity.attributes.journeyId.hasPrefix("preview_")
            && Self.normalizeLineId(oldActivity.attributes.lineId) == Self.normalizeLineId(payloadLineId)
        }
        guard sameCardFamily else { continue }

        let oldTask = self.markSupersededAndCancelTask(activityId: oldActivity.id)
        oldTask?.cancel()
        Task {
          await oldActivity.end(nil, dismissalPolicy: .immediate)
        }
      }

      let attrs = MyCommuteLiveActivityAttributes(
        journeyId: journeyId,
        originStation: originStation,
        destinationStation: destinationStation,
        lineId: lineId,
        lineName: lineName,
        stationId: targetStation,
        cardKind: cardKind
      )

      let state = Self.state(from: payload)
      if !isShushPayload && !isPreviewPayload {
        self.writeMirror(payload)
      }

      do {
        let staleTimeout = TimeInterval(state.segmentMaxDuration > 0 ? state.segmentMaxDuration : 900)
        let staleDate: Date? = state.isOfflineMode
          ? nil
          : (state.etaTimestamp > 0
              ? Date(timeIntervalSince1970: TimeInterval(state.etaTimestamp)).addingTimeInterval(staleTimeout)
              : Date().addingTimeInterval(900))

        let content = ActivityContent(state: state, staleDate: staleDate)

        // Request with pushType: .token to obtain remote APNs updates
        let activity = try Activity<MyCommuteLiveActivityAttributes>.request(
          attributes: attrs,
          content: content,
          pushType: .token
        )

        // 2. Observe Live Activity Push Token updates (handles token rotation)
        self.observePushTokenUpdates(for: activity)

        return activity.id
      } catch {
        print("[MyCommuteLiveActivity] start failed: \(error.localizedDescription)")
        return nil
      }
    }

    AsyncFunction("updateCommuteActivity") { (payload: [String: Any]) -> Void in
      guard #available(iOS 16.2, *) else { return }
      let state = Self.state(from: payload)
      let activities = Activity<MyCommuteLiveActivityAttributes>.activities
      let targetJourneyId = (payload["journeyId"] as? String) ?? ""
      let targetStationId = !((payload["stationId"] as? String) ?? "").isEmpty
        ? (payload["stationId"] as? String ?? "")
        : (payload["originStation"] as? String ?? "")
      let journeyActivities = activities.filter {
        !Self.isShushDisruptionActivity($0) && !$0.attributes.journeyId.hasPrefix("preview_")
      }
      let hasExplicitTarget = !targetJourneyId.isEmpty || !targetStationId.isEmpty
      let activity: Activity<MyCommuteLiveActivityAttributes>? =
        (!targetJourneyId.isEmpty
          ? journeyActivities.first(where: { $0.attributes.journeyId == targetJourneyId })
          : nil)
        ?? (!targetStationId.isEmpty
          ? journeyActivities.first(where: {
              $0.attributes.stationId == targetStationId || $0.attributes.originStation == targetStationId
            })
          : nil)
        ?? (hasExplicitTarget ? nil : journeyActivities.first)
      guard let activity else { return }

      self.writeMirror(payload)

      let previousTier = activity.content.state.severityTier
      let currentTier = state.severityTier
      let isEscalationToSevere = previousTier < 2 && currentTier >= 2

      let lineId = activity.attributes.lineId
      let now = Date().timeIntervalSince1970
      let lastAlert = UserDefaults.standard.double(forKey: "last_alert_\(lineId)")
      let cooldownPassed = (now - lastAlert) > 600.0 // 10 minutes

      let deliveryMode = payload["alertDeliveryMode"] as? String ?? "shush"
      let isLoud = deliveryMode == "loud"

      let alertConfig: AlertConfiguration?
      if isEscalationToSevere && cooldownPassed && isLoud {
        UserDefaults.standard.set(now, forKey: "last_alert_\(lineId)")
        let trimmedStatus = state.statusText.trimmingCharacters(in: .whitespacesAndNewlines)
        let titleText: String
        if currentTier >= 3 && !trimmedStatus.isEmpty {
          let headlineSeparators = [":", " — ", " - ", " ("]
          var shortStatus = trimmedStatus
          for sep in headlineSeparators {
            if let range = shortStatus.range(of: sep) {
              let prefix = String(shortStatus[..<range.lowerBound]).trimmingCharacters(in: .whitespacesAndNewlines)
              if !prefix.isEmpty {
                shortStatus = prefix
              }
            }
          }
          titleText = (!shortStatus.isEmpty && shortStatus.count <= 48)
            ? "\(state.lineName) \(shortStatus.lowercased())"
            : "\(state.lineName) service disruption"
        } else {
          titleText = "\(state.lineName) severe delays"
        }
        alertConfig = AlertConfiguration(
          title: LocalizedStringResource("\(titleText)"),
          body: LocalizedStringResource("\(state.statusText)"),
          sound: .default
        )
      } else {
        alertConfig = nil
      }

      let staleTimeout = TimeInterval(state.segmentMaxDuration > 0 ? state.segmentMaxDuration : 900)
      let staleDate: Date? = state.isOfflineMode
        ? nil
        : (state.etaTimestamp > 0
            ? Date(timeIntervalSince1970: TimeInterval(state.etaTimestamp)).addingTimeInterval(staleTimeout)
            : Date().addingTimeInterval(900))

      let content = ActivityContent(state: state, staleDate: staleDate)
      Task {
        await activity.update(content, alertConfiguration: alertConfig)
      }
    }

    AsyncFunction("endCommuteActivity") { (cardKind: String?, targetId: String?) -> Void in
      guard #available(iOS 16.2, *) else { return }
      // Scoped teardown:
      // - "preview" ends only preview_* cards (never real disruption-* Shush cards)
      // - "shush" ends only non-preview Shush cards matching optional targetId
      // - "journey" (default) ends only non-preview journey cards matching optional station/journey targetId
      let scope = cardKind ?? "journey"
      let isPreviewScope = scope == "preview"
      let isShushScope = scope == "shush"
      let target = (targetId ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let activities = Activity<MyCommuteLiveActivityAttributes>.activities.filter { activity in
        let isPreview = activity.attributes.journeyId.hasPrefix("preview_")
        let isShush = Self.isShushDisruptionActivity(activity)
        if isPreviewScope {
          return isPreview && (target.isEmpty || activity.attributes.journeyId == target)
        }
        if isShushScope {
          return isShush && !isPreview && (target.isEmpty || activity.attributes.journeyId == target)
        }
        guard !isShush && !isPreview else { return false }
        return target.isEmpty
          || activity.attributes.journeyId == target
          || activity.attributes.stationId == target
          || activity.attributes.originStation == target
      }
      let finalState = activities.first?.content.state
      let content = ActivityContent(
        state: finalState ?? Self.emptyState(),
        staleDate: nil
      )
      for activity in activities {
        let oldTask = self.markSupersededAndCancelTask(activityId: activity.id)
        oldTask?.cancel()
        Task {
          await activity.end(content, dismissalPolicy: .immediate)
        }
      }
      if !isShushScope && !isPreviewScope {
        self.clearMirror()
      }
    }

    AsyncFunction("isActivityActive") { () -> Bool in
      guard #available(iOS 16.2, *) else { return false }
      // Only active non-preview commute cards count as a running commute session.
      return Activity<MyCommuteLiveActivityAttributes>.activities.contains {
        !Self.isShushDisruptionActivity($0) && !$0.attributes.journeyId.hasPrefix("preview_")
      }
    }

    AsyncFunction("areActivitiesEnabled") { () -> Bool in
      guard #available(iOS 16.2, *) else { return false }
      return ActivityAuthorizationInfo().areActivitiesEnabled
    }

    AsyncFunction("activityAuthorizationInfo") { () -> [String: Bool] in
      guard #available(iOS 16.2, *) else {
        return ["supported": false, "enabled": false]
      }
      return [
        "supported": true,
        "enabled": ActivityAuthorizationInfo().areActivitiesEnabled
      ]
    }

    AsyncFunction("syncWidgetCache") { (linesJson: String, statusesJson: String) -> Void in
      guard let userDefaults = UserDefaults(suiteName: self.appGroupId) else { return }
      if !linesJson.isEmpty {
        userDefaults.set(linesJson, forKey: "myLines")
      }
      if !statusesJson.isEmpty {
        userDefaults.set(statusesJson, forKey: "cachedLineStatuses")
        userDefaults.set(statusesJson, forKey: "cachedTfLStatus")
        userDefaults.set(Date().timeIntervalSince1970, forKey: "lastSuccessfulFetchEpoch")
      }
      userDefaults.synchronize()
      WidgetCenter.shared.reloadAllTimelines()
    }

    // MARK: - Manual shush state (shared with MyCommuteWidget ToggleShushIntent)
    //
    // "manualShushDate" is a Double unix timestamp in the shared App Group
    // UserDefaults (group.com.mycommute.app); the key is ABSENT when unshushed.
    // Last-writer-wins between the RN app and the widget intent.

    AsyncFunction("getManualShushDate") { () -> Double? in
      guard let userDefaults = UserDefaults(suiteName: self.appGroupId) else { return nil }
      guard userDefaults.object(forKey: "manualShushDate") != nil else { return nil }
      return userDefaults.double(forKey: "manualShushDate")
    }

    AsyncFunction("setManualShushDate") { (epoch: Double?) -> Void in
      guard let userDefaults = UserDefaults(suiteName: self.appGroupId) else { return }
      if let epoch {
        userDefaults.set(epoch, forKey: "manualShushDate")
      } else {
        userDefaults.removeObject(forKey: "manualShushDate")
      }
      userDefaults.synchronize()
    }

    AsyncFunction("getAlertDeliveryMode") { () -> String? in
      guard let userDefaults = UserDefaults(suiteName: self.appGroupId) else { return nil }
      guard let mode = userDefaults.string(forKey: "alertDeliveryMode") else { return nil }
      return (mode == "loud" || mode == "shush" || mode == "off") ? mode : nil
    }

    AsyncFunction("setAlertDeliveryMode") { (mode: String) -> Void in
      guard mode == "loud" || mode == "shush" || mode == "off" else { return }
      guard let userDefaults = UserDefaults(suiteName: self.appGroupId) else { return }
      userDefaults.set(mode, forKey: "alertDeliveryMode")
      userDefaults.synchronize()
      if #available(iOS 18.0, *) {
        ControlCenter.shared.reloadControls(ofKind: "com.mycommute.app.shush-toggle")
      }
    }

    AsyncFunction("getSelectedTrainEndpoint") { () -> String? in
      guard let userDefaults = UserDefaults(suiteName: self.appGroupId) else { return nil }
      guard let endpoint = userDefaults.string(forKey: "selectedTrainEndpoint"), !endpoint.isEmpty else { return nil }
      return endpoint
    }

    AsyncFunction("hasDynamicIsland") { () -> Bool in
      // Dynamic Island is present on iPhone 14 Pro, 14 Pro Max, and all iPhone 15 & 16 series
      if #available(iOS 16.0, *) {
        let isPhone = UIDevice.current.userInterfaceIdiom == .phone
        let screenHeight = UIScreen.main.nativeBounds.height
        // 2556 = 14 Pro, 15, 15 Pro, 16
        // 2796 = 14 Pro Max, 15 Plus, 15 Pro Max, 16 Plus
        // 2622 / 2868 = 16 Pro / 16 Pro Max
        let isDIHeight = screenHeight == 2556 || screenHeight == 2796 || screenHeight == 2622 || screenHeight == 2868
        return isPhone && isDIHeight
      }
      return false
    }

    AsyncFunction("getTimeSensitiveStatus") { () -> String in
      let center = UNUserNotificationCenter.current()
      let settings = await center.notificationSettings()
      if #available(iOS 15.0, *) {
        switch settings.timeSensitiveSetting {
        case .notSupported:
          return "not_supported"
        case .disabled:
          return "disabled"
        case .enabled:
          return "enabled"
        @unknown default:
          return "not_supported"
        }
      }
      return settings.authorizationStatus == .authorized ? "enabled" : "disabled"
    }

    AsyncFunction("checkTimeSensitivePermission") { () -> Bool in
      let center = UNUserNotificationCenter.current()
      let settings = await center.notificationSettings()
      if #available(iOS 15.0, *) {
        return settings.timeSensitiveSetting == .enabled
      }
      return settings.authorizationStatus == .authorized
    }

    AsyncFunction("requestTimeSensitivePermission") { () -> Bool in
      let center = UNUserNotificationCenter.current()
      do {
        var options: UNAuthorizationOptions = [.alert, .sound, .badge]
        if #available(iOS 15.0, *) {
          options.insert(.timeSensitive)
        }
        let granted = try await center.requestAuthorization(options: options)
        return granted
      } catch {
        return false
      }
    }

    AsyncFunction("registerNotificationCategories") { () -> Void in
      self.registerNotificationCategories()
    }

    // Startup race fix: the Push-to-Start observer starts in OnCreate, before
    // JS attaches its listener, so an early token emission would be lost. JS
    // queries this cached value once during initTokenListeners().
    AsyncFunction("getPushToStartToken") { () -> String? in
      return self.getPushToStartTokenLocked()
    }

    Function("getIosMajorVersion") { () -> Int in
      Int(UIDevice.current.systemVersion.split(separator: ".").first ?? "") ?? 0
    }

    AsyncFunction("reconcileShushDisruptionActivities") { () -> Void in
      guard #available(iOS 16.2, *) else { return }
      self.reconcileShushDisruptionActivities(
        Activity<MyCommuteLiveActivityAttributes>.activities,
        incoming: nil
      )
    }

    AsyncFunction("syncDeviceCredentials") { (apiUrl: String?, userId: String?, apiKey: String?) -> Void in
      Self.persistDeviceCredentials(apiUrl: apiUrl, userId: userId, apiKey: apiKey)
    }

    AsyncFunction("getActiveLiveActivityTokens") { () -> [[String: String]] in
      return self.getActiveLiveActivityTokensLocked()
    }
  }

  // MARK: - Thread-safe State Accessors (NSLock)

  private func getPushToStartTokenLocked() -> String? {
    stateLock.lock()
    defer { stateLock.unlock() }
    return cachedPushToStartToken
  }

  private func setPushToStartTokenLocked(_ token: String) {
    stateLock.lock()
    cachedPushToStartToken = token
    stateLock.unlock()
  }

  private func getActiveLiveActivityTokensLocked() -> [[String: String]] {
    var activeIds: Set<String>? = nil
    if #available(iOS 16.2, *) {
      activeIds = Set(
        Activity<MyCommuteLiveActivityAttributes>.activities
          .filter { $0.activityState != .ended && $0.activityState != .dismissed }
          .map { $0.id }
      )
    }
    stateLock.lock()
    defer { stateLock.unlock() }
    return cachedLiveActivityTokens.compactMap { (activityId, entry) in
      if supersededActivityIds.contains(activityId) {
        return nil
      }
      if let activeIds = activeIds, !activeIds.contains(activityId) {
        return nil
      }
      return entry
    }
  }

  private func isActivitySuperseded(_ activityId: String) -> Bool {
    stateLock.lock()
    defer { stateLock.unlock() }
    return supersededActivityIds.contains(activityId)
  }

  private func recordActivitySeen(_ activityId: String) -> Int {
    stateLock.lock()
    defer { stateLock.unlock() }
    if let existing = activitySeenSeq[activityId] {
      return existing
    }
    nextActivitySeq += 1
    activitySeenSeq[activityId] = nextActivitySeq
    return nextActivitySeq
  }

  private func seenSeq(for activityId: String) -> Int {
    stateLock.lock()
    defer { stateLock.unlock() }
    return activitySeenSeq[activityId] ?? 0
  }

  private func markSupersededAndCancelTask(activityId: String) -> Task<Void, Never>? {
    stateLock.lock()
    supersededActivityIds.insert(activityId)
    cachedLiveActivityTokens.removeValue(forKey: activityId)
    let task = observedTokenTasks.removeValue(forKey: activityId)
    stateLock.unlock()
    return task
  }

  private func recordLiveActivityTokenIfActive(activityId: String, journeyId: String, token: String) -> Bool {
    stateLock.lock()
    defer { stateLock.unlock() }
    if supersededActivityIds.contains(activityId) {
      return false
    }
    cachedLiveActivityTokens[activityId] = [
      "activityId": activityId,
      "journeyId": journeyId,
      "token": token
    ]
    return true
  }

  private func emitOrBufferActivityUpdate(_ event: [String: Any]) {
    stateLock.lock()
    let shouldSend = isObservingActivityUpdates
    if !shouldSend {
      if pendingActivityUpdateEvents.count >= 64 {
        pendingActivityUpdateEvents.removeFirst()
      }
      pendingActivityUpdateEvents.append(event)
      stateLock.unlock()
      return
    }
    stateLock.unlock()
    self.sendEvent("onActivityUpdate", event)
  }

  private func startObservingActivityUpdateEventsAndDrain() {
    stateLock.lock()
    isObservingActivityUpdates = true
    let buffered = pendingActivityUpdateEvents
    pendingActivityUpdateEvents.removeAll()
    stateLock.unlock()

    guard !buffered.isEmpty else { return }
    DispatchQueue.main.async { [weak self] in
      guard let self = self else { return }
      for event in buffered {
        self.emitOrBufferActivityUpdate(event)
      }
    }
  }

  private func stopObservingActivityUpdateEvents() {
    stateLock.lock()
    isObservingActivityUpdates = false
    stateLock.unlock()
  }

  private func cancelAllObservations() {
    stateLock.lock()
    let ptsTask = pushToStartTask
    pushToStartTask = nil
    let updatesTask = activityUpdatesTask
    activityUpdatesTask = nil
    let tokenTasks = Array(observedTokenTasks.values)
    observedTokenTasks.removeAll()
    stateLock.unlock()

    ptsTask?.cancel()
    updatesTask?.cancel()
    for task in tokenTasks {
      task.cancel()
    }
  }

  // MARK: - Push-to-Start Token Observation (iOS 17.2+)

  private func startPushToStartObservation() {
    guard #available(iOS 17.2, *) else { return }
    let newTask = Task { [weak self] in
      for await tokenData in Activity<MyCommuteLiveActivityAttributes>.pushToStartTokenUpdates {
        if Task.isCancelled { return }
        guard let self = self else { return }
        let tokenStr = tokenData.map { String(format: "%02x", $0) }.joined()
        self.setPushToStartTokenLocked(tokenStr)
        self.sendEvent("onPushToStartTokenUpdate", ["token": tokenStr])
      }
    }
    stateLock.lock()
    let previousTask = pushToStartTask
    pushToStartTask = newTask
    stateLock.unlock()
    previousTask?.cancel()
  }

  // MARK: - Activity Updates, Shush Dedup & Push Token Observation (iOS 16.2+)

  @available(iOS 16.2, *)
  private static func isShushDisruptionActivity(_ activity: Activity<MyCommuteLiveActivityAttributes>) -> Bool {
    if activity.attributes.cardKind == "journey" {
      return false
    }
    return activity.attributes.cardKind == "shush" || activity.attributes.journeyId.hasPrefix("disruption-")
  }

  private static func normalizeLineId(_ rawLineId: String) -> String {
    var trimmed = rawLineId
      .lowercased()
      .replacingOccurrences(of: " line", with: "")
      .trimmingCharacters(in: .whitespacesAndNewlines)
      .replacingOccurrences(of: "&", with: "-")
      .replacingOccurrences(of: " ", with: "-")
    while trimmed.hasSuffix("-line") {
      trimmed = String(trimmed.dropLast("-line".count))
    }
    let compact = trimmed.replacingOccurrences(of: "-", with: "")
    if compact == "hammersmith" || compact == "hammersmithcity" {
      return "hammersmith-city"
    }
    if compact == "waterloocity" || compact == "waterlooandcity" {
      return "waterloo-city"
    }
    return trimmed
  }

  private func startActivityUpdatesObservation() {
    guard #available(iOS 16.2, *) else { return }
    let existing = Activity<MyCommuteLiveActivityAttributes>.activities
    self.reconcileAndObserveActivities(existing)

    let newTask = Task { [weak self] in
      for await activity in Activity<MyCommuteLiveActivityAttributes>.activityUpdates {
        if Task.isCancelled { return }
        guard let self = self else { return }
        self.handleActivityUpdate(activity)
      }
    }
    stateLock.lock()
    let previousTask = activityUpdatesTask
    activityUpdatesTask = newTask
    stateLock.unlock()
    previousTask?.cancel()
  }

  @available(iOS 16.2, *)
  private func handleActivityUpdate(_ activity: Activity<MyCommuteLiveActivityAttributes>) {
    if activity.activityState == .ended || activity.activityState == .dismissed {
      let oldTask = self.markSupersededAndCancelTask(activityId: activity.id)
      oldTask?.cancel()
      return
    }
    if self.isActivitySuperseded(activity.id) {
      return
    }
    _ = self.recordActivitySeen(activity.id)

    if Self.isShushDisruptionActivity(activity) {
      self.reconcileShushDisruptionActivities(
        Activity<MyCommuteLiveActivityAttributes>.activities,
        incoming: activity
      )
    }

    if !self.isActivitySuperseded(activity.id) {
      self.observePushTokenUpdates(for: activity)
    }
  }

  @available(iOS 16.2, *)
  private func reconcileAndObserveActivities(_ activities: [Activity<MyCommuteLiveActivityAttributes>]) {
    for act in activities {
      if act.activityState == .ended || act.activityState == .dismissed {
        let oldTask = self.markSupersededAndCancelTask(activityId: act.id)
        oldTask?.cancel()
      } else {
        _ = self.recordActivitySeen(act.id)
      }
    }

    self.reconcileShushDisruptionActivities(activities, incoming: nil)

    for act in activities {
      if act.activityState != .ended && act.activityState != .dismissed && !self.isActivitySuperseded(act.id) {
        self.observePushTokenUpdates(for: act)
      }
    }
  }

  @available(iOS 16.2, *)
  private func reconcileShushDisruptionActivities(
    _ activities: [Activity<MyCommuteLiveActivityAttributes>],
    incoming: Activity<MyCommuteLiveActivityAttributes>?
  ) {
    var byId: [String: Activity<MyCommuteLiveActivityAttributes>] = [:]
    for act in activities {
      byId[act.id] = act
    }
    if let incoming = incoming {
      byId[incoming.id] = incoming
    }

    var shushByLine: [String: [Activity<MyCommuteLiveActivityAttributes>]] = [:]
    for act in byId.values {
      // Strictly filter for shush disruption cards; NEVER touch cardKind == "journey" or other lineIds.
      guard Self.isShushDisruptionActivity(act) else { continue }
      guard act.activityState != .ended && act.activityState != .dismissed else { continue }
      guard !self.isActivitySuperseded(act.id) else { continue }
      _ = self.recordActivitySeen(act.id)

      let normLineId = Self.normalizeLineId(act.attributes.lineId)
      guard !normLineId.isEmpty else { continue }
      shushByLine[normLineId, default: []].append(act)
    }

    for (_, group) in shushByLine where group.count > 1 {
      guard let kept = group.max(by: { a, b in
        let tsA = max(a.content.state.sessionStartTime, a.content.state.etaTimestamp)
        let tsB = max(b.content.state.sessionStartTime, b.content.state.etaTimestamp)
        if tsA != tsB {
          return tsA < tsB
        }
        return self.seenSeq(for: a.id) < self.seenSeq(for: b.id)
      }) else { continue }

      for old in group where old.id != kept.id {
        let oldTask = self.markSupersededAndCancelTask(activityId: old.id)
        oldTask?.cancel()
        self.emitOrBufferActivityUpdate([
          "type": "shush_superseded",
          "activityId": old.id,
          "journeyId": old.attributes.journeyId,
          "lineId": old.attributes.lineId
        ])
        Task {
          await old.end(nil, dismissalPolicy: .immediate)
        }
      }
    }
  }

  @available(iOS 16.2, *)
  private func observePushTokenUpdates(for activity: Activity<MyCommuteLiveActivityAttributes>) {
    guard activity.activityState != .ended && activity.activityState != .dismissed else { return }
    // Note: ActivityKit does not expose `Activity.pushType` on `Activity<Attributes>` (and `PushType`
    // is a struct, not an enum). On iOS 18+, `.channel` activities started without `input-push-token`
    // yield `pushToken == nil` and emit no per-card token from `pushTokenUpdates`, so empty tokens
    // are safely ignored without registering or sending anything to the backend.
    let activityId = activity.id
    let journeyId = activity.attributes.journeyId

    stateLock.lock()
    if supersededActivityIds.contains(activityId) || observedTokenTasks[activityId] != nil {
      stateLock.unlock()
      return
    }
    if let initialTokenData = activity.pushToken {
      let initialTokenStr = initialTokenData.map { String(format: "%02x", $0) }.joined()
      if !initialTokenStr.isEmpty {
        cachedLiveActivityTokens[activityId] = [
          "activityId": activityId,
          "journeyId": journeyId,
          "token": initialTokenStr
        ]
      }
    }
    let task = Task { [weak self] in
      for await tokenData in activity.pushTokenUpdates {
        if Task.isCancelled { return }
        guard let self = self else { return }
        if activity.activityState == .ended || activity.activityState == .dismissed {
          let oldTask = self.markSupersededAndCancelTask(activityId: activityId)
          oldTask?.cancel()
          return
        }
        let tokenStr = tokenData.map { String(format: "%02x", $0) }.joined()
        guard !tokenStr.isEmpty else { continue }
        let recorded = self.recordLiveActivityTokenIfActive(
          activityId: activityId,
          journeyId: journeyId,
          token: tokenStr
        )
        if !recorded {
          return
        }
        self.sendEvent("onLiveActivityPushTokenUpdate", [
          "journeyId": journeyId,
          "activityId": activityId,
          "token": tokenStr
        ])
      }
    }
    observedTokenTasks[activityId] = task
    stateLock.unlock()
  }

  // MARK: - Native Notification Categories (iOS 15+)

  private func registerNotificationCategories() {
    if #available(iOS 15.0, *) {
      let viewRerouteAction = UNNotificationAction(
        identifier: "view_reroute",
        title: "🧭 View Reroute",
        options: [.foreground],
        icon: UNNotificationActionIcon(systemImageName: "signpost.right.and.left.fill")
      )
      let shushTodayAction = UNNotificationAction(
        identifier: "shush_today",
        title: "🤫 Shush this line",
        options: [],
        icon: UNNotificationActionIcon(systemImageName: "speaker.slash.fill")
      )
      let rerouteCategory = UNNotificationCategory(
        identifier: "REROUTE_ONLY",
        actions: [viewRerouteAction, shushTodayAction],
        intentIdentifiers: [],
        options: []
      )
      UNUserNotificationCenter.current().getNotificationCategories { existing in
        DispatchQueue.main.async {
          var updated = existing.filter { $0.identifier != "REROUTE_ONLY" }
          updated.insert(rerouteCategory)
          UNUserNotificationCenter.current().setNotificationCategories(updated)
        }
      }
    }
  }

  // MARK: - Mapping helpers

  private static func state(from payload: [String: Any]) -> MyCommuteLiveActivityAttributes.ContentState {
    let lineName = payload["lineName"] as? String ?? ""
    let statusSeverity = payload["statusSeverity"] as? String ?? "good"
    let statusText = payload["statusText"] as? String ?? "On time"
    let reason = payload["reason"] as? String
    let severityTier = payload["severityTier"] as? Int ?? 0
    let nextTrainMinutes = payload["nextTrainMinutes"] as? Int ?? 0
    let etaTimestamp = payload["etaTimestamp"] as? Int ?? Int(Date().addingTimeInterval(480).timeIntervalSince1970)
    let etaDelta = payload["etaDelta"] as? String ?? "On time"
    let isEscalated = payload["isEscalated"] as? Bool ?? (severityTier >= 3)
    let detourLine = payload["detourLine"] as? String
    let detourMinutes = payload["detourMinutes"] as? Int
    let detourStatus = payload["detourStatus"] as? String
    let delayRepayEligible = payload["delayRepayEligible"] as? Bool ?? false
    let estimatedFare = payload["estimatedFare"] as? String
    let delayMinutes = payload["delayMinutes"] as? Int ?? 0
    let tunnelState = payload["tunnelState"] as? String ?? "normal"
    let progress = payload["progress"] as? Double ?? 0.0
    let segmentMaxDuration = payload["segmentMaxDuration"] as? Int ?? 180
    let phase = payload["phase"] as? String ?? "approaching"
    let selectedEndpoint = payload["selectedEndpoint"] as? String
    let availableEndpoints = payload["availableEndpoints"] as? [String]
    let branchName = payload["branchName"] as? String
    let sessionStartTime = payload["sessionStartTime"] as? Int ?? 0
    let currentStationName = payload["currentStationName"] as? String
    let destinationStationName = payload["destinationStationName"] as? String
    let availableLines = payload["availableLines"] as? [String]
    let availableLineNames = payload["availableLineNames"] as? [String]
    let nextStationName = payload["nextStationName"] as? String
    let nextStationEtaMinutes = payload["nextStationEtaMinutes"] as? Int
    let nextStationEtaTimestamp = payload["nextStationEtaTimestamp"] as? Int
    let isStaleEta = payload["isStaleEta"] as? Bool

    var approachingEndpoints: [ApproachingEndpoint] = []
    if let rawEndpoints = payload["approachingEndpoints"] as? [[String: Any]] {
      for item in rawEndpoints.prefix(4) {
        let dest = item["destinationName"] as? String ?? ""
        if dest.isEmpty { continue }
        approachingEndpoints.append(
          ApproachingEndpoint(
            destinationName: dest,
            branchText: item["branchText"] as? String,
            minutesToArrival: item["minutesToArrival"] as? Int ?? 0,
            previousStationName: item["previousStationName"] as? String,
            remainingStationSequence: item["remainingStationSequence"] as? [String],
            stopsAway: item["stopsAway"] as? Int ?? 1,
            etaTimestamp: item["etaTimestamp"] as? Int ?? 0
          )
        )
      }
    }

    var arrivals: [Arrival] = []
    if let raw = payload["arrivals"] as? [[String: Any]] {
      for (idx, item) in raw.prefix(3).enumerated() {
        let dest = item["destinationName"] as? String ?? ""
        let tts = item["timeToStationSeconds"] as? Int ?? 0
        let via = item["via"] as? String
        let branch = item["branch"] as? String
        arrivals.append(
          Arrival(
            destinationName: dest,
            timeToStationSeconds: tts,
            isHero: idx == 0,
            via: via,
            branch: branch
          )
        )
      }
    }

    return MyCommuteLiveActivityAttributes.ContentState(
      lineName: lineName,
      statusSeverity: statusSeverity,
      statusText: statusText,
      reason: reason,
      severityTier: severityTier,
      nextTrainMinutes: nextTrainMinutes,
      etaTimestamp: etaTimestamp,
      etaDelta: etaDelta,
      isEscalated: isEscalated,
      detourLine: detourLine,
      detourMinutes: detourMinutes,
      detourStatus: detourStatus,
      delayRepayEligible: delayRepayEligible,
      estimatedFare: estimatedFare,
      delayMinutes: delayMinutes,
      tunnelState: tunnelState,
      progress: progress,
      segmentMaxDuration: segmentMaxDuration,
      arrivals: arrivals.isEmpty ? nil : arrivals,
      phase: phase,
      selectedEndpoint: selectedEndpoint,
      availableEndpoints: availableEndpoints,
      branchName: branchName,
      sessionStartTime: sessionStartTime,
      currentStationName: currentStationName,
      destinationStationName: destinationStationName,
      availableLines: availableLines,
      availableLineNames: availableLineNames,
      approachingEndpoints: approachingEndpoints.isEmpty ? nil : approachingEndpoints,
      nextStationName: nextStationName,
      nextStationEtaMinutes: nextStationEtaMinutes,
      nextStationEtaTimestamp: nextStationEtaTimestamp,
      isStaleEta: isStaleEta
    )
  }

  private static func emptyState() -> MyCommuteLiveActivityAttributes.ContentState {
    MyCommuteLiveActivityAttributes.ContentState(
      lineName: "",
      statusSeverity: "good",
      statusText: "On time",
      severityTier: 0,
      nextTrainMinutes: 0,
      etaTimestamp: 0,
      etaDelta: "On time",
      isEscalated: false,
      detourLine: nil,
      detourMinutes: nil,
      detourStatus: nil,
      delayRepayEligible: false,
      estimatedFare: nil,
      delayMinutes: 0,
      tunnelState: "normal",
      progress: 0.0,
      segmentMaxDuration: 180,
      arrivals: nil,
      phase: "approaching",
      selectedEndpoint: nil,
      availableEndpoints: nil,
      branchName: nil,
      sessionStartTime: 0,
      currentStationName: nil,
      destinationStationName: nil
    )
  }

  // MARK: - App Group mirror (for the Widget Extension process)

  private func mirrorURL() -> URL? {
    guard let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroupId) else {
      return nil
    }
    return container.appendingPathComponent(mirrorFileName)
  }

  private func writeMirror(_ payload: [String: Any]) {
    if let userDefaults = UserDefaults(suiteName: appGroupId) {
      var updated = false
      if let backendUrl = payload["backendUrl"] as? String, !backendUrl.isEmpty {
        userDefaults.set(backendUrl, forKey: "backendApiUrl")
        updated = true
      }
      if let userId = payload["userId"] as? String, !userId.isEmpty {
        userDefaults.set(userId, forKey: "deviceUserId")
        updated = true
      }
      if let apiKey = payload["apiKey"] as? String, !apiKey.isEmpty {
        userDefaults.set(apiKey, forKey: "deviceApiKey")
        updated = true
      }
      if updated {
        userDefaults.synchronize()
      }
    }
    guard let url = mirrorURL() else { return }
    let slim: [String: Any] = [
      "stationId": payload["stationId"] ?? "",
      "lineId": payload["lineId"] ?? "",
      "lineName": payload["lineName"] ?? "",
      "statusText": payload["statusText"] ?? "On time",
      "severityTier": payload["severityTier"] ?? 0,
      "isEscalated": payload["isEscalated"] ?? false,
      "detourLine": payload["detourLine"] ?? "",
      "etaTimestamp": payload["etaTimestamp"] ?? 0,
      "tunnelState": payload["tunnelState"] ?? "normal"
    ]
    try? JSONSerialization.data(withJSONObject: slim).write(to: url)
  }

  private func clearMirror() {
    guard let url = mirrorURL() else { return }
    try? FileManager.default.removeItem(at: url)
  }
}
