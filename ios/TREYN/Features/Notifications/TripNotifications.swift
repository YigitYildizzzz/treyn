import Foundation
import UserNotifications

/// The notifications TREYN sends: a note before each departure — flight, train, bus or
/// ferry — a heads-up when an upcoming trip has a missing leg, the question whether two
/// trips are really one, and, the morning after a trip ends, a question: how was it? The
/// first-run screen lists exactly these; anything added here is added there in the same
/// change.
///
/// Scheduled on the phone from the archive, never pushed from a server: the trips and their
/// times are already here, a notification the phone schedules itself still arrives on a
/// plane, and no device token goes anywhere.
///
/// Rebuilt from scratch after every load the server answers, so what is pending is exactly
/// what the archive says now — a trip added, a flight moved, a journey deleted — and nothing
/// left over from before.
enum TripNotifications {
    /// Ours, so a rebuild removes only what it put there.
    private static let prefix = "treyn."
    /// iOS keeps 64 pending for an app; the soonest are the ones that matter.
    private static let limit = 60

    struct Planned: Equatable {
        let id: String
        let date: Date
        let title: String
        let body: String
        let journeyId: UUID
        /// The missing leg to open straight onto, for the heads-up about one.
        var gapId: String? = nil
    }

    /// Looks up the missing legs of trips still to come, then rebuilds. Without permission
    /// it does nothing and asks the server nothing.
    static func refresh(
        journeys: [Journey], merges: [MergeSuggestionDTO] = [], using appSession: AppSession, now: Date = .now,
    ) async {
        guard await isAllowed() else { return }
        var gaps: [UUID: [GapDTO]] = [:]
        for journey in journeys where journey.start > now {
            do throws(APIError) {
                gaps[journey.id] = try await appSession.client.gaps(journeyId: journey.id.uuidString).gaps
            } catch {
                // Better the notifications already pending than a rebuild that silently
                // drops a warning because the network blinked.
                return
            }
        }
        let asked = askedMerges
        var planned = plan(journeys: journeys, gaps: gaps, now: now)
        planned += plan(merges: merges.filter { !asked.contains($0.id) }, now: now)
        await reschedule(planned.sorted { $0.date < $1.date })
        askedMerges = asked.union(merges.map(\.id))
    }

    /// "Same trip?", once for each pair, a moment after the archive that found it opened.
    /// Tapping it opens the first trip, where the question is asked in full.
    static func plan(merges: [MergeSuggestionDTO], now: Date) -> [Planned] {
        merges.map { pair in
            Planned(
                id: "\(prefix)merge.\(pair.id)",
                date: now.addingTimeInterval(5),
                title: String(localized: "Same trip?"),
                body: String(localized: "\(pair.first.title) on \(Fmt.dayMonth(pair.first.startsAt)) and \(pair.second.title) on \(Fmt.dayMonth(pair.second.startsAt)) look like the way out and the way home. Tap to make them one trip."),
                journeyId: UUID(uuidString: pair.first.id) ?? UUID(),
            )
        }
    }

    /// Pairs already asked about on this phone, so a question comes once rather than at
    /// every open. The answer itself lives on the server.
    private static var askedMerges: Set<String> {
        get { Set(UserDefaults.standard.stringArray(forKey: "treyn.mergesAsked") ?? []) }
        set { UserDefaults.standard.set(Array(newValue), forKey: "treyn.mergesAsked") }
    }

    /// What should be pending for these journeys, soonest first. Pure, so it can be read
    /// and checked without a phone.
    static func plan(journeys: [Journey], gaps: [UUID: [GapDTO]], now: Date) -> [Planned] {
        var planned: [Planned] = []
        for journey in journeys where journey.end > now {
            for item in journey.items {
                guard case .segment(let leg) = item else { continue }
                let at = leg.scheduledDeparture.addingTimeInterval(-lead(for: leg.mode))
                guard at > now else { continue }
                planned.append(Planned(
                    id: "\(prefix)departure.\(leg.id.uuidString)",
                    date: at,
                    title: farewell(for: leg.mode),
                    body: departureLine(leg),
                    journeyId: journey.id,
                ))
            }

            // The morning after it ends, while there is no answer yet. Answering takes it
            // away at the next rebuild.
            if journey.review == nil, let at = morning(after: journey.end), at > now {
                planned.append(Planned(
                    id: "\(prefix)review.\(journey.id.uuidString)",
                    date: at,
                    title: String(localized: "How was \(journey.title)?"),
                    body: String(localized: "A few stars and a note for yourself, while it is still fresh."),
                    journeyId: journey.id,
                ))
            }

            if let missing = gaps[journey.id], let first = missing.first,
               let at = ahead(of: journey.start, now: now) {
                let more = missing.count - 1
                planned.append(Planned(
                    id: "\(prefix)gap.\(journey.id.uuidString)",
                    date: at,
                    title: String(localized: "Forgot a leg?"),
                    // Named by its day, not its title: a trip called "Rome" missing the leg
                    // from Rome reads as a riddle.
                    body: more > 0
                        ? String(localized: "Your trip on \(Fmt.dayMonth(journey.firstDay, in: "UTC")) has nothing yet from \(first.from.city) to \(first.to.city), and \(more) more. Tap to add it.")
                        : String(localized: "Your trip on \(Fmt.dayMonth(journey.firstDay, in: "UTC")) has nothing yet from \(first.from.city) to \(first.to.city). Tap to add it."),
                    journeyId: journey.id,
                    gapId: first.id,
                ))
            }
        }
        return planned.sorted { $0.date < $1.date }
    }

    /// Ten the morning after the trip ends, wherever the phone is by then.
    private static func morning(after end: Date) -> Date? {
        let calendar = Calendar.autoupdatingCurrent
        return calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: end))
            .flatMap { calendar.date(bySettingHour: 10, minute: 0, second: 0, of: $0) }
    }

    static func isAllowed() async -> Bool {
        switch await UNUserNotificationCenter.current().notificationSettings().authorizationStatus {
        case .authorized, .provisional, .ephemeral: true
        default: false
        }
    }

    /// On sign-out: nobody should hear about the last person's flights.
    static func clear() {
        let center = UNUserNotificationCenter.current()
        center.removeAllPendingNotificationRequests()
        center.removeAllDeliveredNotifications()
    }

    // MARK: Private

    private static func reschedule(_ planned: [Planned]) async {
        let center = UNUserNotificationCenter.current()
        let ours = await center.pendingNotificationRequests().map(\.identifier).filter { $0.hasPrefix(prefix) }
        center.removePendingNotificationRequests(withIdentifiers: ours)

        for item in planned.prefix(limit) {
            // An interval, not a calendar date: a flight leaves at one instant wherever
            // the phone happens to be when it fires.
            let interval = item.date.timeIntervalSinceNow
            guard interval > 1 else { continue }
            let content = UNMutableNotificationContent()
            content.title = item.title
            content.body = item.body
            content.sound = .default
            var info: [String: String] = ["journeyId": item.journeyId.uuidString]
            if let gapId = item.gapId { info["gap"] = gapId }
            content.userInfo = info
            let trigger = UNTimeIntervalNotificationTrigger(timeInterval: interval, repeats: false)
            try? await center.add(UNNotificationRequest(identifier: item.id, content: content, trigger: trigger))
        }
    }

    /// How long before departure the note arrives. Two hours for a flight: on the way to
    /// the airport, before the phone goes away. One for the rest: a station or a pier asks
    /// for less time than a security queue.
    private static func lead(for mode: TransportMode) -> TimeInterval {
        mode == .flight ? 2 * 60 * 60 : 60 * 60
    }

    private static func farewell(for mode: TransportMode) -> String {
        switch mode {
        case .flight: String(localized: "Have a safe flight")
        case .ferry: String(localized: "Have a good crossing")
        default: String(localized: "Have a good journey")
        }
    }

    /// "TK198 to Tokyo leaves at 01:25", in the departure's own time — the time on the
    /// ticket, not the phone's.
    private static func departureLine(_ leg: Segment) -> String {
        let time = Fmt.time(leg.scheduledDeparture, in: leg.departureTimezone)
        if let code = leg.serviceCode, !code.isEmpty {
            return String(localized: "\(code) to \(leg.destination.city) leaves at \(time).")
        }
        switch leg.mode {
        case .flight: return String(localized: "Your flight to \(leg.destination.city) leaves at \(time).")
        case .train: return String(localized: "Your train to \(leg.destination.city) leaves at \(time).")
        case .bus: return String(localized: "Your bus to \(leg.destination.city) leaves at \(time).")
        default: return String(localized: "Your ferry to \(leg.destination.city) leaves at \(time).")
        }
    }

    /// Ten in the morning two days before, else the day before, else six hours before: the
    /// first of those still to come. Fixed points, so a rebuild never keeps pushing it on.
    private static func ahead(of start: Date, now: Date) -> Date? {
        let calendar = Calendar.autoupdatingCurrent
        let day = calendar.startOfDay(for: start)
        let tenAM = { (offset: Int) -> Date? in
            calendar.date(byAdding: .day, value: offset, to: day)
                .flatMap { calendar.date(bySettingHour: 10, minute: 0, second: 0, of: $0) }
        }
        return [tenAM(-2), tenAM(-1), start.addingTimeInterval(-6 * 60 * 60)]
            .compactMap { $0 }
            .first { $0 > now && $0 < start }
    }
}

/// Where a tapped notification asked to go. The system's callback sets it; the journeys
/// list reads it, opens the journey and clears it.
@Observable
final class NotificationRouter: NSObject, UNUserNotificationCenterDelegate {
    var journeyToOpen: UUID?
    /// A missing leg to answer as soon as its journey is on screen.
    var gapToAnswer: String?

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
    ) async {
        let info = response.notification.request.content.userInfo
        guard let raw = info["journeyId"] as? String, let id = UUID(uuidString: raw) else { return }
        let gap = info["gap"] as? String
        await MainActor.run {
            gapToAnswer = gap
            journeyToOpen = id
        }
    }

    /// Shown with the app open too: a note about a flight matters most at the gate, with
    /// the boarding pass on screen. Kept in the list as well, or a banner missed while
    /// looking at something else is gone for good.
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
    ) async -> UNNotificationPresentationOptions {
        [.banner, .list, .sound]
    }
}
