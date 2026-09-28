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
    @State private var year: Int
    @State private var showingShare = false
    @State private var showingPlans = false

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

        if summary.handAdded > 0 {
            Text("\(summary.handAdded) \(summary.handAdded == 1 ? "record" : "records") added by hand \(summary.handAdded == 1 ? "is" : "are") on your map but not counted here.")
                .font(Type.caption)
                .foregroundStyle(Palette.inkTertiary)
                .fixedSize(horizontal: false, vertical: true)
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
