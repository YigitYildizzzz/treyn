import SwiftUI

struct JourneysView: View {
    @Environment(Archive.self) private var archive
    @Environment(AppSession.self) private var appSession
    @Binding var isImporting: Bool
    @State private var search = ""
    @State private var filter = JourneyFilter()
    @State private var showingFilters = false
    @State private var showingAccount = false
    @State private var showingPlans = false
    @State private var showingConsent = false
    @State private var path = NavigationPath()
    @Environment(NotificationRouter.self) private var router

    /// Documents read and waiting on the person. Distinct from the review banner below,
    /// which is about uncertain fields in records already filed.
    private var pendingImportsBanner: some View {
        let count = archive.pendingImports.count
        // To the list of them, never straight to the first: a first draft that cannot be
        // finished used to stand in front of every other one.
        return NavigationLink {
            PendingImportsView()
        } label: {
            HStack(spacing: Space.m) {
                Image(systemName: "tray.full.fill")
                    .font(.system(size: 20))
                    .foregroundStyle(Palette.navy)

                VStack(alignment: .leading, spacing: 1) {
                    Text(count == 1 ? "1 booking is waiting for you"
                                    : "\(count) bookings are waiting for you")
                        .font(Type.bodyEmphasis)
                        .foregroundStyle(Palette.ink)
                    Text("We read them. Nothing is filed until you agree.")
                        .font(Type.caption)
                        .foregroundStyle(Palette.inkSecondary)
                }

                Spacer(minLength: Space.s)

                Image(systemName: "chevron.right")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Palette.inkTertiary)
            }
            .padding(Space.l)
            .background(
                RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
                    .fill(Palette.navy.opacity(0.08))
            )
        }
        .buttonStyle(.plain)
    }

    /// Bookings kept but not yet read, because this month's allowance is used.
    ///
    /// Leads with what happens anyway — they are read on the reset day — and only then
    /// mentions a plan. Leading with the upgrade would read as holding somebody's bookings
    /// hostage, which is not what is happening: nothing is lost either way.
    private var heldImportsBanner: some View {
        let count = archive.heldImports.count
        let quota = archive.importQuota
        return VStack(alignment: .leading, spacing: Space.m) {
            HStack(alignment: .top, spacing: Space.m) {
                Image(systemName: "clock.fill")
                    .font(.system(size: 20))
                    .foregroundStyle(Palette.brass)

                VStack(alignment: .leading, spacing: 2) {
                    Text(count == 1 ? "1 booking is waiting to be read"
                                    : "\(count) bookings are waiting to be read")
                        .font(Type.bodyEmphasis)
                        .foregroundStyle(Palette.ink)
                    Text(heldDetail(count: count, quota: quota))
                        .font(Type.caption)
                        .foregroundStyle(Palette.inkSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }

            if quota?.upgrade != nil {
                Button("See plans") { showingPlans = true }
                    .buttonStyle(SecondaryButtonStyle())
            }
        }
        .padding(Space.l)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
                .fill(Palette.brass.opacity(0.08))
        )
        // Buying a plan reads what was waiting straight away, so the list is fetched again
        // on the way back and the banner turns into drafts to review.
        .sheet(isPresented: $showingPlans, onDismiss: reload) {
            PlansView()
        }
    }

    /// Bookings that arrived before the person allowed them to be read. Nothing has been
    /// sent anywhere; this is where the question is asked.
    private var consentBanner: some View {
        let count = archive.awaitingConsent.count
        return VStack(alignment: .leading, spacing: Space.m) {
            HStack(alignment: .top, spacing: Space.m) {
                Image(systemName: "hand.raised.fill")
                    .font(.system(size: 20))
                    .foregroundStyle(Palette.navy)
                VStack(alignment: .leading, spacing: 2) {
                    Text(count == 1 ? "1 booking is waiting for your permission"
                                    : "\(count) bookings are waiting for your permission")
                        .font(Type.bodyEmphasis)
                        .foregroundStyle(Palette.ink)
                    Text("They're kept, unread, until you allow TREYN to read bookings with AI.")
                        .font(Type.caption)
                        .foregroundStyle(Palette.inkSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Button("Review and allow") { showingConsent = true }
                .buttonStyle(SecondaryButtonStyle())
        }
        .padding(Space.l)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
                .fill(Palette.navy.opacity(0.07))
        )
        .sheet(isPresented: $showingConsent) {
            AIConsentView()
        }
    }

    /// Separate sentences rather than one with "it"/"them" spliced in, so each can be
    /// translated whole.
    private func heldDetail(count: Int, quota: ImportQuotaDTO?) -> LocalizedStringKey {
        guard let quota else {
            return "This month's automatic documents are used. They're read when your allowance resets."
        }
        let day = Fmt.day(fromISO: quota.resetsOn).map(Fmt.dayMonth) ?? quota.resetsOn
        switch (count == 1, quota.upgrade) {
        case (true, let upgrade?):
            return "This month's \(quota.allowance) automatic documents are used. We'll read it on \(day), or sooner with \(upgrade)."
        case (false, let upgrade?):
            return "This month's \(quota.allowance) automatic documents are used. We'll read them on \(day), or sooner with \(upgrade)."
        case (true, nil):
            return "This month's \(quota.allowance) automatic documents are used. We'll read it on \(day)."
        case (false, nil):
            return "This month's \(quota.allowance) automatic documents are used. We'll read them on \(day)."
        }
    }

    private func reload() {
        Task { await archive.load(using: appSession, force: true) }
    }

    /// Opens the journey a tapped notification named, once the archive holds it: at launch
    /// the tap can arrive before the list does.
    private func openRequestedJourney() {
        guard let id = router.journeyToOpen,
              let journey = archive.journeys.first(where: { $0.id == id })
        else { return }
        router.journeyToOpen = nil
        path = NavigationPath([journey])
    }

    var body: some View {
        NavigationStack(path: $path) {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: Space.xl, pinnedViews: []) {
                    header

                    if let copyFrom = archive.showingCopyFrom {
                        offlineNote(copyFrom)
                            .padding(.horizontal, Space.gutter)
                    }

                    switch archive.state {
                    case .loading where archive.journeys.isEmpty:
                        LoadingNote()
                            .padding(.horizontal, Space.gutter)
                    case .failed(let message):
                        RetryNote(message: message) { reload() }
                            .padding(.horizontal, Space.gutter)
                    case .ready where archive.journeys.isEmpty:
                        EmptyArchiveNote(importAddress: appSession.importAddress)
                            .padding(.horizontal, Space.gutter)
                    default:
                        EmptyView()
                    }

                    if isFinding {
                        results
                    } else {
                        overview
                    }
                }
                .padding(.bottom, Space.xxxl)
            }
            .pageBackground()
            .scrollIndicators(.hidden)
            .searchable(text: $search, prompt: "Trips, cities, flights")
            // In a task of its own: the refresh hands the empty list over to the loading
            // state, the pull it started from goes away, and SwiftUI cancels whatever that
            // pull was still awaiting — the request with it.
            .refreshable { await Task { await archive.load(using: appSession, force: true) }.value }
            .task { await archive.load(using: appSession) }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        showingFilters = true
                    } label: {
                        Label("Filters", systemImage: filter.isActive
                              ? "line.3.horizontal.decrease.circle.fill"
                              : "line.3.horizontal.decrease.circle")
                    }
                    .tint(filter.isActive ? Palette.navy : Palette.inkSecondary)
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        isImporting = true
                    } label: {
                        Label("Add a record", systemImage: "plus")
                    }
                    .tint(Palette.navy)
                }
                ToolbarItem(placement: .topBarLeading) {
                    Button {
                        showingAccount = true
                    } label: {
                        Label("Account", systemImage: "person.crop.circle")
                    }
                    .tint(Palette.inkSecondary)
                }
            }
            .navigationDestination(for: Journey.self) { journey in
                JourneyDetailView(journey: journey)
            }
            .onChange(of: router.journeyToOpen) { openRequestedJourney() }
            .onChange(of: archive.journeys) { openRequestedJourney() }
            .sheet(isPresented: $showingAccount) {
                AccountView()
            }
            .sheet(isPresented: $showingFilters) {
                JourneyFilterSheet(
                    filter: $filter,
                    journeys: archive.journeys,
                    hasPlus: hasPlus,
                    onPlansClosed: reload,
                )
            }
        }
    }

    // MARK: Offline

    /// The archive still opens without a signal; this says it is the saved copy, and from
    /// when, so a trip added on another device a minute ago is not mistaken for missing.
    private func offlineNote(_ copyFrom: Date) -> some View {
        let when = Calendar.current.isDateInToday(copyFrom)
            ? Fmt.time(copyFrom)
            : "\(Fmt.dayMonth(copyFrom)), \(Fmt.time(copyFrom))"
        return HStack(spacing: Space.s) {
            Image(systemName: archive.copyIsOffline ? "wifi.slash" : "icloud.slash")
                .font(.system(size: 12, weight: .semibold))
            Text(archive.copyIsOffline
                 ? "Offline · your archive as of \(when)"
                 : "Can't reach TREYN · your archive as of \(when)")
                .font(Type.caption)
        }
        .foregroundStyle(Palette.inkSecondary)
        .padding(.horizontal, Space.m)
        .padding(.vertical, Space.s)
        .background(Capsule().fill(Palette.sunken))
        .accessibilityElement(children: .combine)
    }

    // MARK: Finding

    /// Filters are a Plus feature; the plan comes with the list, from the server.
    private var hasPlus: Bool {
        guard let plan = archive.importQuota?.plan else { return false }
        return plan == "plus" || plan == "tier777"
    }

    private var isFinding: Bool {
        !search.trimmingCharacters(in: .whitespaces).isEmpty || filter.isActive
    }

    private var found: [Journey] {
        archive.journeys
            .filter { $0.matches(search: search) && $0.matches(filter) }
            .sorted { $0.start > $1.start }
    }

    private var results: some View {
        let matches = found
        return VStack(alignment: .leading, spacing: Space.m) {
            HStack(alignment: .firstTextBaseline) {
                SectionHeader(title: matches.count == 1 ? "1 trip" : "\(matches.count) trips")
                Spacer()
                if filter.isActive {
                    Button("Clear filters") { filter = JourneyFilter() }
                        .font(Type.caption)
                        .tint(Palette.navy)
                }
            }
            .padding(.horizontal, Space.gutter)

            if matches.isEmpty {
                Text("Nothing matches. Try a city, a country, an airline or a flight number.")
                    .font(Type.callout)
                    .foregroundStyle(Palette.inkSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, Space.gutter)
            } else {
                VStack(spacing: Space.m) {
                    ForEach(matches) { journey in
                        NavigationLink(value: journey) {
                            PastJourneyRow(journey: journey)
                        }
                        .buttonStyle(Pressable(scale: 0.985))
                    }
                }
                .padding(.horizontal, Space.gutter)
            }
        }
    }

    // MARK: Overview

    @ViewBuilder
    private var overview: some View {
                    if let next = archive.nextJourney {
                        UpcomingJourneyCard(journey: next)
                            .padding(.horizontal, Space.gutter)
                    }

                    // Every trip after the next one. Only the next was ever drawn, so a
                    // second booked trip was in the count above and nowhere on screen.
                    if archive.upcoming.count > 1 {
                        laterSection
                    }

                    ForEach(archive.mergeSuggestions) { suggestion in
                        MergeSuggestionCard(suggestion: suggestion)
                            .padding(.horizontal, Space.gutter)
                    }

                    if !archive.pendingImports.isEmpty {
                        pendingImportsBanner
                            .padding(.horizontal, Space.gutter)
                    }

                    if !archive.awaitingConsent.isEmpty {
                        consentBanner
                            .padding(.horizontal, Space.gutter)
                    }

                    if !archive.heldImports.isEmpty {
                        heldImportsBanner
                            .padding(.horizontal, Space.gutter)
                    }

                    if !archive.reviewQueue.isEmpty {
                        reviewBanner
                            .padding(.horizontal, Space.gutter)
                    }

                    pastSection
    }

    // MARK: Header

    private var header: some View {
        VStack(alignment: .leading, spacing: Space.xs) {
            Text("Journeys")
                .font(Type.display)
                .foregroundStyle(Palette.ink)
                .treynDisplayTracking()

            Text(archiveSummary)
                .font(Type.callout)
                .foregroundStyle(Palette.inkSecondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, Space.gutter)
        .padding(.top, Space.s)
    }

    /// `LocalizedStringKey`, not `String`: a `String` handed to `Text` is shown verbatim,
    /// so returning one here would quietly leave this line in English in every language.
    private var archiveSummary: LocalizedStringKey {
        let count = archive.journeys.count
        let modes = archive.usedModes.count
        // Singulars matter on a first trip: "1 journeys" is the line a new user reads
        // before anything else in the app.
        let j = count == 1 ? "1 journey" : "\(count) journeys"
        let m = modes == 1 ? "1 mode" : "\(modes) modes"
        let countries = archive.countryCount
        let c = countries == 1 ? "1 country" : "\(countries) countries"
        return "\(j) · \(m) · \(c)"
    }

    // MARK: Review banner

    /// Opens the first journey with something to confirm. This was a button with an empty
    /// action — it looked tappable and did nothing, which is worse than not being a button.
    private var reviewBanner: some View {
        let total = archive.reviewQueue.reduce(0) { $0 + $1.itemsNeedingReview }
        return NavigationLink(value: archive.reviewQueue.first) {
            HStack(spacing: Space.m) {
                Image(systemName: "questionmark.circle.fill")
                    .font(.system(size: 20))
                    .foregroundStyle(Palette.unverified)

                VStack(alignment: .leading, spacing: 1) {
                    Text("\(total) fields need your confirmation")
                        .font(Type.bodyEmphasis)
                        .foregroundStyle(Palette.ink)
                    Text("We never file anything we aren't sure about")
                        .font(Type.caption)
                        .foregroundStyle(Palette.inkSecondary)
                }

                Spacer(minLength: 0)

                Image(systemName: "chevron.right")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(Palette.inkTertiary)
            }
            .padding(Space.l)
            .background(
                RoundedRectangle(cornerRadius: Radius.large, style: .continuous)
                    .fill(Palette.unverified.opacity(0.07))
            )
            .overlay(
                RoundedRectangle(cornerRadius: Radius.large, style: .continuous)
                    .strokeBorder(Palette.unverified.opacity(0.22), lineWidth: 1)
            )
        }
        .buttonStyle(Pressable())
    }

    // MARK: Past

    private var laterSection: some View {
        let later = Array(archive.upcoming.dropFirst())
        return VStack(alignment: .leading, spacing: Space.m) {
            SectionHeader(title: "Later", trailing: later.count == 1 ? "1 journey" : "\(later.count) journeys")
                .padding(.horizontal, Space.gutter)
            VStack(spacing: Space.m) {
                ForEach(later) { journey in
                    NavigationLink(value: journey) {
                        PastJourneyRow(journey: journey)
                    }
                    .buttonStyle(Pressable(scale: 0.985))
                }
            }
            .padding(.horizontal, Space.gutter)
        }
    }

    private var pastSection: some View {
        VStack(alignment: .leading, spacing: Space.l) {
            ForEach(groupedPast, id: \.year) { group in
                VStack(alignment: .leading, spacing: Space.m) {
                    SectionHeader(
                        title: LocalizedStringKey(group.year),
                        trailing: "\(group.journeys.count) journeys"
                    )
                    .padding(.horizontal, Space.gutter)

                    VStack(spacing: Space.m) {
                        ForEach(group.journeys) { journey in
                            NavigationLink(value: journey) {
                                PastJourneyRow(journey: journey)
                            }
                            .buttonStyle(Pressable(scale: 0.985))
                        }
                    }
                    .padding(.horizontal, Space.gutter)
                }
            }
        }
    }

    private var groupedPast: [(year: String, journeys: [Journey])] {
        let grouped = Dictionary(grouping: archive.past) { Fmt.year($0.start) }
        return grouped
            .map { (year: $0.key, journeys: $0.value.sorted { $0.start > $1.start }) }
            .sorted { $0.year > $1.year }
    }
}

// MARK: - Upcoming card

/// The hero. One journey, given real estate, because the single most useful thing a travel
/// archive can do on launch day is put the next departure in front of you.
struct UpcomingJourneyCard: View {
    let journey: Journey

    private var firstSegment: Segment? {
        journey.items
            .sorted { $0.timelinePosition < $1.timelinePosition }
            .compactMap { if case .segment(let s) = $0 { s } else { nil } }
            .first
    }

    var body: some View {
        NavigationLink(value: journey) {
            VStack(alignment: .leading, spacing: Space.l) {
                HStack(spacing: Space.s) {
                    Text("Upcoming").treynEyebrow(Palette.navy)
                    Circle().fill(Palette.inkTertiary).frame(width: 3, height: 3)
                    Text(Fmt.countdown(to: journey.start)).treynEyebrow(Palette.inkSecondary)
                    Spacer()
                    if journey.itemsNeedingReview > 0 {
                        NeedsReviewBadge(count: journey.itemsNeedingReview)
                    }
                }

                VStack(alignment: .leading, spacing: 3) {
                    Text(journey.title)
                        .font(Type.title)
                        .foregroundStyle(Palette.ink)
                        .treynDisplayTracking()
                        .multilineTextAlignment(.leading)

                    Text(journey.dates)
                        .font(Type.figureSmall)
                        .foregroundStyle(Palette.inkSecondary)
                }

                RouteSummary(journey: journey)

                if let first = firstSegment {
                    Hairline()
                    NextStepRow(segment: first)
                }
            }
            .padding(Space.l)
            .frame(maxWidth: .infinity, alignment: .leading)
            .cardSurface()
        }
        .buttonStyle(Pressable(scale: 0.985))
    }
}

/// "İlk adım" — the very next thing that happens on this trip.
private struct NextStepRow: View {
    let segment: Segment

    var body: some View {
        HStack(spacing: Space.m) {
            ModeGlyph(mode: segment.mode, size: 32)

            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: Space.xs) {
                    // Each end in its own zone: these are the two times printed on the
                    // ticket, and they are the only two the traveller will act on.
                    Text(Fmt.time(segment.departure, in: segment.departureTimezone))
                        .font(Type.figure)
                        .foregroundStyle(Palette.ink)
                    Image(systemName: "arrow.right")
                        .font(.system(size: 9, weight: .semibold))
                        .foregroundStyle(Palette.inkTertiary)
                    Text(Fmt.time(segment.arrival, in: segment.arrivalTimezone))
                        .font(Type.figure)
                        .foregroundStyle(Palette.inkSecondary)
                }
                Text("\(segment.origin.city) → \(segment.destination.city)")
                    .font(Type.caption)
                    .foregroundStyle(Palette.inkSecondary)
            }

            Spacer(minLength: 0)

            VStack(alignment: .trailing, spacing: 1) {
                if let code = segment.serviceCode {
                    Text(code)
                        .font(Type.code)
                        .foregroundStyle(Palette.ink)
                }
                Text(Fmt.dayMonth(segment.departure, in: segment.departureTimezone))
                    .font(Type.caption)
                    .foregroundStyle(Palette.inkTertiary)
            }
        }
    }
}

// MARK: - Past row

struct PastJourneyRow: View {
    let journey: Journey

    var body: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            HStack(alignment: .top, spacing: Space.m) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(journey.title)
                        .font(Type.place)
                        .foregroundStyle(Palette.ink)
                        .multilineTextAlignment(.leading)
                    Text(journey.dates)
                        .font(Type.figureSmall)
                        .foregroundStyle(Palette.inkSecondary)
                }

                Spacer(minLength: Space.s)

                HStack(spacing: -6) {
                    ForEach(journey.modes) { mode in
                        ModeGlyph(mode: mode, size: 24)
                            .background(Circle().fill(Palette.surface).padding(-1.5))
                    }
                }
            }

            RouteSummary(journey: journey)

            HStack(spacing: Space.s) {
                // Only the exception: a trip added by hand, which earns no status. A
                // "Documented" on every card was noise; how each record is backed is one
                // tap away, on the trip.
                if journey.evidence == .selfReported {
                    EvidenceChip(level: journey.evidence)
                }
                if journey.nights > 0 {
                    Text("\(journey.nights) nights")
                        .font(Type.caption)
                        .foregroundStyle(Palette.inkTertiary)
                }
                Spacer()
                if journey.note != nil {
                    Image(systemName: "note.text")
                        .font(.system(size: 11))
                        .foregroundStyle(Palette.inkTertiary)
                }
            }
        }
        .padding(Space.l)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardSurface()
    }
}

#Preview {
    JourneysView(isImporting: .constant(false))
        .environment(Archive())
}
