import SwiftUI

/// A year of travel, put together — and a card to share it. Plus.
///
/// Counted the same way as every share card: travel that has happened, backed by a
/// booking. A free account sees one true figure from its own year and what Plus would
/// add, never an invented or blurred one.
struct YearRecapView: View {
    let hasPlus: Bool
    var onPlansClosed: () -> Void = {}

    @Environment(Archive.self) private var archive
    @Environment(AppSession.self) private var appSession
    @State private var year: Int
    @State private var showingShare = false
    @State private var showingPlans = false
    @State private var makingBook = false
    @State private var book: URL?

    init(hasPlus: Bool, year: Int, onPlansClosed: @escaping () -> Void = {}) {
        self.hasPlus = hasPlus
        self.onPlansClosed = onPlansClosed
        _year = State(initialValue: year)
    }

    private var years: [Int] {
        let calendar = Calendar.current
        return Array(Set(archive.past.map { calendar.component(.year, from: $0.start) })).sorted(by: >)
    }

    private var recap: YearRecap { YearRecap(journeys: archive.journeys, year: year) }

    /// The book is 777's, decided by the plan the server reported like every other gate.
    private var has777: Bool { archive.importQuota?.plan == "tier777" }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Space.xl) {
                HStack(alignment: .firstTextBaseline) {
                    Text("Your \(String(year))")
                        .font(Type.display)
                        .foregroundStyle(Palette.ink)
                        .treynDisplayTracking()
                    Spacer()
                    if years.count > 1 {
                        Picker("Year", selection: $year) {
                            ForEach(years, id: \.self) { Text(String($0)).tag($0) }
                        }
                        .pickerStyle(.menu)
                        .tint(Palette.navy)
                    }
                }

                if hasPlus { content(recap) } else { locked(recap) }
            }
            .padding(.horizontal, Space.gutter)
            .padding(.bottom, Space.xxxl)
        }
        .background(Palette.paper)
        .scrollIndicators(.hidden)
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $showingShare) {
            ShareCardSheet(summary: recap.summary, title: "\(String(year)) in travel", hasPlus: hasPlus)
        }
        .sheet(isPresented: $showingPlans, onDismiss: onPlansClosed) {
            PlansView()
        }
        .sheet(item: $book) { url in
            YearBookPreview(url: url)
        }
    }

    // MARK: Plus

    @ViewBuilder
    private func content(_ recap: YearRecap) -> some View {
        let summary = recap.summary
        LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], alignment: .leading, spacing: Space.l) {
            StatTile(value: "\(summary.journeys)", label: summary.journeys == 1 ? "Trip" : "Trips")
            StatTile(value: "\(summary.countries)", label: "Countries")
            StatTile(value: Fmt.distance(kilometres: summary.kilometres), label: "Distance", caption: "Great-circle")
            StatTile(value: "\(summary.nights)", label: "Nights away")
        }
        .padding(Space.l)
        .cardSurface()

        if !recap.newCountries.isEmpty {
            fact(
                title: "First time in",
                value: recap.newCountries.joined(separator: ", "),
                symbol: "sparkles",
            )
        }

        if let trip = recap.longestTrip {
            fact(
                title: "Longest trip",
                value: trip.nights > 0
                    ? "\(trip.title) · \(trip.nights) \(trip.nights == 1 ? "night" : "nights")"
                    : "\(trip.title) · \(Fmt.distance(kilometres: trip.kilometres))",
                symbol: "calendar",
            )
        }

        if !recap.distanceByMode.isEmpty {
            VStack(alignment: .leading, spacing: Space.m) {
                SectionHeader(title: "Distance by mode")
                VStack(spacing: 0) {
                    ForEach(Array(recap.distanceByMode.enumerated()), id: \.offset) { index, entry in
                        if index > 0 { Hairline(inset: Space.l) }
                        HStack(spacing: Space.m) {
                            ModeGlyph(mode: entry.mode, size: 26)
                            Text(entry.mode.label)
                                .font(Type.callout)
                                .foregroundStyle(Palette.ink)
                            Spacer()
                            Text(Fmt.distance(kilometres: entry.kilometres))
                                .font(Type.figureSmall)
                                .foregroundStyle(Palette.inkSecondary)
                        }
                        .padding(Space.l)
                    }
                }
                .cardSurface()
            }
        }

        Button {
            showingShare = true
        } label: {
            Label("Share your year", systemImage: "square.and.arrow.up")
        }
        .buttonStyle(PrimaryButtonStyle())

        bookSection

        if summary.handAdded > 0 {
            Text("\(summary.handAdded) \(summary.handAdded == 1 ? "record" : "records") added by hand \(summary.handAdded == 1 ? "is" : "are") on your map but not counted here.")
                .font(Type.caption)
                .foregroundStyle(Palette.inkTertiary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    // MARK: The book

    /// The year as a PDF book on 777; on Plus, what 777 would add, said plainly.
    @ViewBuilder
    private var bookSection: some View {
        if has777 {
            VStack(alignment: .leading, spacing: Space.s) {
                Button {
                    makeBook()
                } label: {
                    HStack(spacing: Space.s) {
                        if makingBook { ProgressView().controlSize(.small) }
                        Label(makingBook ? "Making the book" : "Make the year's book", systemImage: "book.closed")
                    }
                }
                .buttonStyle(SecondaryButtonStyle())
                .disabled(makingBook)
                Text("Every trip of the year with its map, as a PDF to keep or print.")
                    .font(Type.caption)
                    .foregroundStyle(Palette.inkTertiary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        } else {
            VStack(alignment: .leading, spacing: Space.m) {
                Text("The year as a book, every trip with its map, as a PDF to keep or print. It comes with 777.")
                    .font(Type.callout)
                    .foregroundStyle(Palette.inkSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                Button("See 777") { showingPlans = true }
                    .buttonStyle(SecondaryButtonStyle())
            }
            .padding(Space.l)
            .frame(maxWidth: .infinity, alignment: .leading)
            .cardSurface()
        }
    }

    private func makeBook() {
        makingBook = true
        Task {
            // A turn of the run loop first, so "Making the book" is on screen before the
            // pages are drawn.
            await Task.yield()
            let session = appSession.session
            let owner = session?.displayName.flatMap { $0.isEmpty ? nil : $0 }
                ?? String((session?.email ?? "").prefix(while: { $0 != "@" }))
            book = YearBook.make(journeys: archive.journeys, year: year, owner: owner)
            makingBook = false
        }
    }

    private func fact(title: LocalizedStringKey, value: String, symbol: String) -> some View {
        HStack(alignment: .top, spacing: Space.m) {
            Image(systemName: symbol)
                .font(.system(size: 15, weight: .medium))
                .foregroundStyle(Palette.brass)
                .frame(width: 22)
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(Type.caption)
                    .foregroundStyle(Palette.inkTertiary)
                Text(value)
                    .font(Type.bodyEmphasis)
                    .foregroundStyle(Palette.ink)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
        .padding(Space.l)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardSurface()
    }

    // MARK: Free

    private func locked(_ recap: YearRecap) -> some View {
        VStack(alignment: .leading, spacing: Space.m) {
            Text(recap.summary.journeys == 0
                 ? "Plus puts each year of travel together."
                 : "\(recap.summary.journeys) \(recap.summary.journeys == 1 ? "trip" : "trips") in \(String(year)). Plus puts the year together.")
                .font(Type.bodyEmphasis)
                .foregroundStyle(Palette.ink)
                .fixedSize(horizontal: false, vertical: true)
            Text("Distance by mode, the countries you reached for the first time, your longest trip, and a card to share it.")
                .font(Type.callout)
                .foregroundStyle(Palette.inkSecondary)
                .fixedSize(horizontal: false, vertical: true)
            Button("See plans") { showingPlans = true }
                .buttonStyle(SecondaryButtonStyle())
        }
        .padding(Space.l)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardSurface()
    }
}
