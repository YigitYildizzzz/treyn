import SwiftUI
import UserNotifications

@main
struct TREYNApp: App {
    @State private var archive = Archive()
    @State private var appSession: AppSession
    /// One store for the life of the app, listening from launch — not from when somebody
    /// opens the plans screen. A purchase interrupted before the server recorded it is
    /// handed back by StoreKit on the next launch, and it has to find a listener there.
    ///
    /// Built here, once, rather than lazily in `body`: `body` runs many times, and a store
    /// created in it can be created twice, which is two listeners recording one purchase.
    @State private var store: Store
    /// Set as the notification delegate before the first frame: a tap on a notification
    /// that launches the app is delivered during launch, and has to find it there.
    @State private var router: NotificationRouter

    init() {
        let session = AppSession()
        let store = Store(session: session)
        store.startListening()
        let router = NotificationRouter()
        UNUserNotificationCenter.current().delegate = router
        _appSession = State(initialValue: session)
        _store = State(initialValue: store)
        _router = State(initialValue: router)
    }

    var body: some Scene {
        WindowGroup {
            Group {
                if appSession.isSignedIn {
                    RootView()
                        .environment(archive)
                        .environment(store)
                        .environment(router)
                } else {
                    // The model is rebuilt with the session each time, so a sign-out
                    // followed by a sign-in cannot reuse a half-finished code step.
                    SignInView()
                        .environment(SignInModel(onSignedIn: { appSession.signIn($0) }))
                }
            }
            .environment(appSession)
            // Pickers, relative dates and capitals follow the same English the text is in.
            .environment(\.locale, Fmt.appLocale)
            .tint(Palette.navy)
            .animation(.snappy(duration: 0.3), value: appSession.isSignedIn)
        }
    }
}

/// The app's single source of truth for travel records.
///
/// Observable and main-actor isolated: there is no background mutation here, and until
/// profiling says a list of a few hundred journeys is a problem, there shouldn't be.
@Observable
final class Archive {
    /// What the archive is doing, so a screen can tell an empty archive from one that has
    /// not loaded yet. Conflating those two is how an app shows "nothing here" to somebody
    /// whose records simply have not arrived.
    enum LoadState: Equatable {
        case idle
        case loading
        case ready
        case failed(String)
    }

    var journeys: [Journey]
    private(set) var state: LoadState = .idle

    /// Documents the parser has read and the person has not yet agreed to.
    ///
    /// Held apart from `journeys` because that is exactly what they are: nothing enters
    /// the archive until it is confirmed, and a screen that mixed the two would be
    /// showing records as filed that nobody has looked at.
    private(set) var pendingImports: [ImportJobDTO] = []

    /// Bookings that arrived after the month's allowance was used: stored, not yet read.
    /// Shown, because a forwarded booking that silently goes nowhere is one somebody
    /// assumes we lost.
    private(set) var heldImports: [ImportJobDTO] = []
    /// Forwarded before the person allowed bookings to be read. Kept, unread.
    private(set) var awaitingConsent: [ImportJobDTO] = []
    /// Nil until the server has said; the app asks only once it knows the answer is no.
    private(set) var aiConsent: AIConsentDTO?
    private(set) var importQuota: ImportQuotaDTO?
    /// Trips that look like one — the way out and the way home, forwarded apart — waiting
    /// on the person's yes or no. Empty when the server is older or could not say.
    private(set) var mergeSuggestions: [MergeSuggestionDTO] = []

    /// Defaults to empty, not to sample data. A screen that renders invented journeys when
    /// the network is slow teaches the person to distrust everything else it shows.
    init(journeys: [Journey] = []) {
        self.journeys = journeys
    }

    var isEmpty: Bool { journeys.isEmpty && state == .ready }

    /// Set while the list on screen is the saved copy because the server could not be
    /// reached: when that copy was taken. Nil whenever the server has just answered.
    private(set) var showingCopyFrom: Date?
    /// Why the saved copy is on screen: no connection at all, rather than a server that
    /// did not answer. "Offline" is only said when it is true.
    private(set) var copyIsOffline = true
    private var lastLoadedAt: Date?

    /// Loaded again when the person comes back to the app or the phone comes back online,
    /// if the list on screen is the saved copy or ten minutes old. Loading only when the
    /// list first appeared left a moment without signal at that instant — a phone waking,
    /// a plane landing — saying "Offline" until somebody thought to pull to refresh.
    func refreshIfStale(using appSession: AppSession) async {
        guard state != .loading, appSession.isSignedIn else { return }
        let stale = lastLoadedAt.map { Date.now.timeIntervalSince($0) > 600 } ?? false
        guard showingCopyFrom != nil || stale else { return }
        await load(using: appSession, force: true)
    }

    /// Whose archive is in memory, so a different sign-in on the same phone starts clean.
    private var ownerId: String?

    /// Fetch everything the archive holds.
    ///
    /// One request: the list carries its journeys' records, so the cards and the map are
    /// drawn from the same answer rather than a fan-out of follow-up calls.
    ///
    /// The saved copy goes on screen first, before the request, so the archive opens at
    /// once and opens at all without a signal. The server's answer replaces it; if there
    /// is no answer, the saved copy stays, marked with when it was saved.
    func load(using appSession: AppSession, force: Bool = false) async {
        guard appSession.isSignedIn, let userId = appSession.session?.userId else { return }
        if ownerId != userId {
            // Somebody else signed in: nothing of the last person's stays on screen.
            ownerId = userId
            journeys = []
            pendingImports = []
            heldImports = []
            awaitingConsent = []
            aiConsent = nil
            importQuota = nil
            mergeSuggestions = []
            showingCopyFrom = nil
            lastLoadedAt = nil
            state = .idle
        }
        if state == .loading { return }
        if state == .ready, !force, showingCopyFrom == nil { return }

        var snapshotDate: Date?
        if journeys.isEmpty, let snapshot = ArchiveCache.load(for: userId) {
            journeys = snapshot.journeys
            importQuota = snapshot.quota
            snapshotDate = snapshot.savedAt
        }

        state = .loading
        do {
            // Both in flight together: they are drawn on the same screen, and doing them
            // in sequence means the banner appears a beat after the list.
            async let journeyDTOs = appSession.client.journeys()
            async let importDTOs = appSession.client.imports()

            journeys = try await journeyDTOs.compactMap { $0.toJourney() }
            let importList = try await importDTOs
            pendingImports = importList.items.filter(\.isWaitingForReview)
            heldImports = importList.items.filter(\.isHeld)
            awaitingConsent = importList.items.filter(\.isAwaitingConsent)
            aiConsent = importList.aiConsent
            importQuota = importList.quota
            showingCopyFrom = nil
            lastLoadedAt = .now
            state = .ready
            // A question, not part of the archive: if it cannot be asked now, it is asked
            // at the next open, and the list on screen does not wait for it.
            if let found = try? await appSession.client.mergeSuggestions() {
                mergeSuggestions = found.items
            }
            ArchiveCache.save(ArchiveSnapshot(
                ownerId: userId, journeys: journeys, quota: importQuota, savedAt: .now,
            ))
            // What is pending follows what the server just said, in the background: a list
            // on screen should not wait for notifications to be rebuilt.
            let latest = journeys
            let merges = mergeSuggestions
            Task { await TripNotifications.refresh(journeys: latest, merges: merges, using: appSession) }
        } catch {
            // `async let` widens the typed throw to `any Error`, so the narrowing happens
            // here. Anything that is not one of ours is a bug, and says so rather than
            // being dressed up as a network problem.
            let apiError = error as? APIError ?? .malformed(String(describing: error))

            // An expired token is not an error to show: there is nothing to do about it
            // except sign in again, which this does.
            if apiError == .unauthorized {
                appSession.signOut()
                return
            }

            // Called off, not failed: whatever was on screen before is still true.
            if apiError == .cancelled {
                state = lastLoadedAt == nil && journeys.isEmpty ? .idle : .ready
                return
            }

            // No signal, or the server is down, and there is something to show: show it,
            // and say how old it is, rather than an error over an archive the person has.
            if apiError.isRetryable, !journeys.isEmpty {
                copyIsOffline = apiError == .offline
                showingCopyFrom = snapshotDate ?? lastLoadedAt ?? showingCopyFrom ?? .now
                state = .ready
                return
            }
            state = .failed(apiError.message)
        }
    }

    var upcoming: [Journey] {
        journeys.filter(\.isUpcoming).sorted { $0.start < $1.start }
    }

    var past: [Journey] {
        journeys.filter { !$0.isUpcoming }.sorted { $0.start > $1.start }
    }

    var nextJourney: Journey? { upcoming.first }

    // MARK: Aggregates for the atlas

    var allPlaces: [Place] {
        var seen = Set<String>()
        return journeys.flatMap(\.places).compactMap { seen.insert($0.id).inserted ? $0 : nil }
    }

    var countryCount: Int { Set(journeys.flatMap(\.countries)).count }

    // MARK: What has added up
    //
    // The atlas totals count travel that has happened. A flight next week is in the
    // archive and belongs on the map, but saying somebody has flown three thousand
    // kilometres before they have boarded is simply untrue — so these are past-only, all
    // six of them. The Journeys tab counts the whole archive instead, because that is
    // what it lists.

    var travelledPlaces: [Place] {
        var seen = Set<String>()
        return past.flatMap(\.places).compactMap { seen.insert($0.id).inserted ? $0 : nil }
    }

    var travelledCountryCount: Int { Set(past.flatMap(\.countries)).count }

    func travelledSegmentCount(for mode: TransportMode) -> Int {
        past.flatMap(\.items).filter { $0.mode == mode }.count
    }

    var travelledModes: [TransportMode] {
        TransportMode.allCases.filter { travelledSegmentCount(for: $0) > 0 }
    }

    var totalNights: Int { past.reduce(0) { $0 + $1.nights } }

    /// Great-circle only, and every surface showing it has to say so — rail and road
    /// distance is materially longer and presenting them as one number is a small lie.
    var totalGreatCircleKilometres: Double {
        past.reduce(0) { $0 + $1.greatCircleKilometres }
    }

    /// How many records use a mode, across the whole archive.
    ///
    /// Counted over every journey, not just past ones. The header beside it counts all
    /// journeys and all countries, so counting modes differently produced "1 journey,
    /// 0 modes, 1 country" for somebody whose only trip has not happened yet.
    func segmentCount(for mode: TransportMode) -> Int {
        journeys.flatMap(\.items).filter { $0.mode == mode }.count
    }

    var usedModes: [TransportMode] {
        TransportMode.allCases.filter { segmentCount(for: $0) > 0 }
    }

    var reviewQueue: [Journey] {
        journeys.filter { $0.itemsNeedingReview > 0 }
    }

    /// Reload until the new journey shows up, or until it is clearly not coming.
    ///
    /// Polling rather than waiting on the server: the confirm endpoint answers as soon as
    /// the decision is durable, which is the right contract — it should not block on a
    /// queue. Giving up after a few seconds is deliberate too. The record is safe either
    /// way, and a spinner that never ends is worse than a list that catches up on the
    /// next pull.
    private func waitForArrival(using appSession: AppSession, from previousCount: Int) async {
        for delay in [400, 700, 1200, 2000, 3000] {
            try? await Task.sleep(for: .milliseconds(delay))
            await load(using: appSession, force: true)
            if journeys.count > previousCount { return }
        }
    }

    /// Agree to a draft, then reload so the new journey appears where it belongs.
    ///
    /// The pending entry is dropped straight away rather than waiting for the reload: the
    /// person just pressed confirm, and leaving the banner up reads as a failure.
    /// The price the parser read, converted to minor units for sending.
    ///
    /// Nil when the document stated no total, or when the figure will not parse — a price
    /// we cannot read is better absent than approximated, because the person will type a
    /// blank and will not re-check a plausible-looking number.
    private func bookingTotal(_ job: ImportJobDTO) -> ConfirmTotal? {
        guard let total = job.total,
              let value = Decimal(
                string: total.amount, locale: Locale(identifier: "en_US_POSIX")),
              value > 0
        else { return nil }
        return ConfirmTotal(
            amountMinor: Money.minor(value, total.currency),
            currency: total.currency,
            paidOn: total.purchaseDate,
        )
    }

    func confirm(
        _ job: ImportJobDTO, filling edits: [String: DraftEdit] = [:], using appSession: AppSession,
    ) async -> String? {
        let records = job.records.map { ConfirmRecord(from: $0, filling: edits[$0.id]) }
        guard !records.isEmpty else { return "There is nothing in this document to confirm." }

        do {
            try await appSession.client.confirmImport(
                id: job.id, records: records, journeyTitle: nil,
                total: bookingTotal(job))
            pendingImports.removeAll { $0.id == job.id }

            // Confirming only records the decision. A worker then turns it into a journey,
            // which takes a moment, so reloading immediately finds nothing and the person
            // is told their booking vanished. Wait for it to land instead.
            await waitForArrival(using: appSession, from: journeys.count)
            return nil
        } catch {
            if error == .unauthorized { appSession.signOut(); return nil }
            return error.message
        }
    }

    /// "Don't add this": off the list at once, then the list and the allowance reloaded,
    /// because a unit given back may be exactly what a held booking was waiting for.
    func discard(_ job: ImportJobDTO, using appSession: AppSession) async -> String? {
        do {
            _ = try await appSession.client.discardImport(id: job.id)
            pendingImports.removeAll { $0.id == job.id }
            heldImports.removeAll { $0.id == job.id }
            awaitingConsent.removeAll { $0.id == job.id }
            await load(using: appSession, force: true)
            return nil
        } catch {
            if error == .unauthorized { appSession.signOut(); return nil }
            return error.message
        }
    }

    // MARK: Same trip?

    /// "Same trip": the second becomes part of the first, and the archive is fetched again
    /// so the two cards become one.
    func merge(_ suggestion: MergeSuggestionDTO, using appSession: AppSession) async -> String? {
        do {
            try await appSession.client.mergeJourneys(keep: suggestion.first.id, other: suggestion.second.id)
            mergeSuggestions.removeAll { $0.id == suggestion.id }
            await load(using: appSession, force: true)
            return nil
        } catch {
            if error == .unauthorized { appSession.signOut(); return nil }
            return error.message
        }
    }

    /// "Keep apart": not asked again, here or on another phone.
    func keepApart(_ suggestion: MergeSuggestionDTO, using appSession: AppSession) async {
        mergeSuggestions.removeAll { $0.id == suggestion.id }
        try? await appSession.client.keepJourneysApart(first: suggestion.first.id, second: suggestion.second.id)
    }
}
