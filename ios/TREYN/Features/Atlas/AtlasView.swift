import SwiftUI
import MapKit

struct AtlasView: View {
    @Environment(Archive.self) private var archive
    @Environment(AppSession.self) private var appSession
    @State private var showingShare = false
    /// Framed on every route the archive has, and again whenever that changes. Opening on
    /// Europe left a trip to Tokyo off the edge, to be found by pinching every time.
    @State private var camera: MapCameraPosition = .region(Self.europeRegion)

    /// Plus features on this screen are decided by the plan the server reported with the
    /// archive, never by a flag of the app's own.
    private var hasPlus: Bool {
        guard let plan = archive.importQuota?.plan else { return false }
        return plan == "plus" || plan == "tier777"
    }

    private func reload() {
        Task { await archive.load(using: appSession, force: true) }
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Space.xl) {
                    header
                    map.padding(.horizontal, Space.gutter)
                    figures.padding(.horizontal, Space.gutter)
                    yearCard.padding(.horizontal, Space.gutter)
                    // Directly under the totals: distance and countries say where travel
                    // took you, and this says what it cost — the same question asked of
                    // the same trips.
                    SpendingSection().padding(.horizontal, Space.gutter)
                    modeBreakdown.padding(.horizontal, Space.gutter)
                    yearsSection.padding(.horizontal, Space.gutter)
                }
                .padding(.bottom, Space.xxxl)
            }
            .pageBackground()
            .scrollIndicators(.hidden)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        showingShare = true
                    } label: {
                        Label("Share your atlas", systemImage: "square.and.arrow.up")
                    }
                    .tint(Palette.navy)
                    .disabled(archive.past.isEmpty)
                }
            }
            .sheet(isPresented: $showingShare) {
                ShareCardSheet(
                    summary: TravelSummary(journeys: archive.journeys),
                    title: "My travel atlas",
                    hasPlus: hasPlus,
                    onPlansClosed: reload,
                )
            }
        }
    }

    // MARK: Your year

    /// The way into the yearly recap, for the latest year with travel in it.
    @ViewBuilder
    private var yearCard: some View {
        let calendar = Calendar.current
        if let latest = archive.past.map({ calendar.component(.year, from: $0.start) }).max() {
            NavigationLink {
                YearRecapView(hasPlus: hasPlus, year: latest, onPlansClosed: reload)
            } label: {
                HStack(spacing: Space.m) {
                    Image(systemName: "sparkles")
                        .font(.system(size: 17, weight: .medium))
                        .foregroundStyle(Palette.brass)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Your \(String(latest)) in travel")
                            .font(Type.bodyEmphasis)
                            .foregroundStyle(Palette.ink)
                        Text(hasPlus ? "The year put together, with a card to share" : "The year put together, with Plus")
                            .font(Type.caption)
                            .foregroundStyle(Palette.inkSecondary)
                    }
                    Spacer(minLength: Space.s)
                    Image(systemName: "chevron.right")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(Palette.inkTertiary)
                }
                .padding(Space.l)
                .frame(maxWidth: .infinity, alignment: .leading)
                .cardSurface()
            }
            .buttonStyle(Pressable(scale: 0.985))
        }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: Space.xs) {
            Text("Atlas")
                .font(Type.display)
                .foregroundStyle(Palette.ink)
                .treynDisplayTracking()
            Text("Where you've been, the lines you've taken, what has added up")
                .font(Type.callout)
                .foregroundStyle(Palette.inkSecondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, Space.gutter)
        .padding(.top, Space.s)
    }

    // MARK: Map

    private var map: some View {
        VStack(alignment: .leading, spacing: Space.s) {
            // Drawn larger than the card and shrunk into it when the routes are wider than
            // MapKit will zoom out to: on a phone it stops at about 140° of longitude, and
            // Lisbon to Tokyo is more. The lines and dots grow by as much, so they look the
            // same; only the map's own lettering comes out smaller.
            GeometryReader { proxy in
                let scale = mapScale
                routesMap(scale: scale)
                    .frame(width: proxy.size.width * scale, height: proxy.size.height * scale)
                    .scaleEffect(1 / scale, anchor: .topLeading)
            }
            .onChange(of: archive.allPlaces.filter(\.isLocated).map(\.id), initial: true) {
                camera = allRoutes
            }
            // Back to everything after zooming in on one corner of it.
            .overlay(alignment: .bottomTrailing) {
                if MKCoordinateRegion(fitting: archive.allPlaces) != nil {
                    Button {
                        withAnimation(.snappy) { camera = allRoutes }
                    } label: {
                        Image(systemName: "arrow.up.left.and.arrow.down.right")
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(Palette.ink)
                            .frame(width: 34, height: 34)
                            .background(.regularMaterial, in: Circle())
                    }
                    .buttonStyle(.plain)
                    .padding(Space.s)
                    .accessibilityLabel("Show all your routes")
                }
            }
            .frame(height: 260)
            .clipShape(RoundedRectangle(cornerRadius: Radius.large, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: Radius.large, style: .continuous)
                    .strokeBorder(Palette.rule, lineWidth: 1)
            )

            // The honesty line. These are straight lines between endpoints, not recorded
            // tracks — saying so costs one caption and buys the whole map its credibility.
            Text("Lines connect two points. They are not recorded routes.")
                .font(Type.caption)
                .foregroundStyle(Palette.inkTertiary)
        }
    }

    /// Every place in the archive on screen; Europe while there is none yet.
    private func routesMap(scale: CGFloat) -> some View {
        Map(position: $camera, interactionModes: [.pan, .zoom]) {
            ForEach(Array(routeLines.enumerated()), id: \.offset) { _, line in
                MapPolyline(coordinates: line.coordinates)
                    .stroke(
                        Palette.mode(line.mode).opacity(line.isUpcoming ? 0.32 : 0.75),
                        style: StrokeStyle(lineWidth: 1.6 * scale, lineCap: .round, dash: [5 * scale, 4 * scale])
                    )
            }

            ForEach(archive.allPlaces.filter(\.isLocated)) { place in
                Annotation(place.city, coordinate: place.coordinate) {
                    Circle()
                        .fill(Palette.ink)
                        .frame(width: 7 * scale, height: 7 * scale)
                        .overlay(Circle().strokeBorder(Palette.paper, lineWidth: 1.5 * scale))
                }
                .annotationTitles(.hidden)
            }
        }
        // Muted emphasis, no points of interest: the map is a backdrop for the user's
        // own routes, not a place to go looking for restaurants. Standard emphasis
        // fights the warm paper palette badly.
        .mapStyle(.standard(elevation: .flat, emphasis: .muted, pointsOfInterest: .excludingAll))
    }

    /// How much larger than the card the map is drawn: 1 while the routes fit as it is.
    private var mapScale: CGFloat {
        guard let region = MKCoordinateRegion(fitting: archive.allPlaces) else { return 1 }
        return min(max(region.span.longitudeDelta / 140, 1), 2.6)
    }

    private var allRoutes: MapCameraPosition {
        .region(MKCoordinateRegion(fitting: archive.allPlaces) ?? Self.europeRegion)
    }

    private static var europeRegion: MKCoordinateRegion {
        MKCoordinateRegion(
            center: CLLocationCoordinate2D(latitude: 47.5, longitude: 12.0),
            span: MKCoordinateSpan(latitudeDelta: 26, longitudeDelta: 34)
        )
    }

    private struct RouteLine {
        let coordinates: [CLLocationCoordinate2D]
        let mode: TransportMode
        /// Booked, not flown. Drawn fainter, because the totals below do not count it and
        /// a map that shows the two identically contradicts them.
        let isUpcoming: Bool
    }

    private var routeLines: [RouteLine] {
        archive.journeys.flatMap { journey in
            journey.items.map { (journey.isUpcoming, $0) }
        }.compactMap { upcoming, item in
            guard case .segment(let seg) = item else { return nil }
            // A leg is only drawable when both ends are located. One end at (0, 0) would
            // put the line in the Atlantic, which is a worse answer than no line: the
            // record itself is still in the timeline where it belongs.
            guard seg.origin.isLocated, seg.destination.isLocated else { return nil }
            return RouteLine(
                coordinates: [seg.origin.coordinate, seg.destination.coordinate],
                mode: seg.mode,
                isUpcoming: upcoming
            )
        }
    }

    // MARK: Figures

    private var figures: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            SectionHeader(title: "Totals")

            VStack(spacing: Space.l) {
                HStack(alignment: .top, spacing: Space.l) {
                    StatTile(value: "\(archive.past.count)", label: "Journeys")
                    StatTile(value: "\(archive.travelledCountryCount)", label: "Countries")
                    StatTile(value: "\(archive.totalNights)", label: "Nights")
                }

                Hairline()

                HStack(alignment: .top, spacing: Space.l) {
                    StatTile(
                        value: Fmt.distance(kilometres: archive.totalGreatCircleKilometres),
                        label: "Distance",
                        caption: "Great-circle estimate",
                        tint: Palette.navy
                    )
                    StatTile(
                        value: "\(archive.travelledPlaces.count)",
                        label: "Places"
                    )
                    StatTile(
                        value: "\(archive.travelledModes.count)",
                        label: "Modes"
                    )
                }
            }
            .padding(Space.l)
            .cardSurface()

            // Without this, an archive holding only a booked trip shows a line on the map
            // above six zeros, and the only available conclusion is that something is
            // broken. It is not: nothing has been travelled yet.
            if !archive.upcoming.isEmpty {
                Text("Trips you have not taken yet are on the map, but not in these totals.")
                    .font(Type.caption)
                    .foregroundStyle(Palette.inkTertiary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            Text("Distance is measured great-circle. Rail and road journeys run longer in reality.")
                .font(Type.caption)
                .foregroundStyle(Palette.inkTertiary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    // MARK: Modes

    private var modeBreakdown: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            SectionHeader(title: "By mode")

            VStack(spacing: Space.m) {
                ForEach(archive.usedModes) { mode in
                    ModeBar(
                        mode: mode,
                        count: archive.segmentCount(for: mode),
                        total: maxModeCount
                    )
                }
            }
            .padding(Space.l)
            .cardSurface()
        }
    }

    private var maxModeCount: Int {
        max(archive.usedModes.map { archive.segmentCount(for: $0) }.max() ?? 1, 1)
    }

    // MARK: Years

    private var yearsSection: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            SectionHeader(title: "By year", trailing: "Your own history")

            VStack(spacing: 0) {
                ForEach(yearStats, id: \.year) { stat in
                    HStack(spacing: Space.m) {
                        Text(stat.year)
                            .font(Type.figure)
                            .foregroundStyle(Palette.ink)
                            .frame(width: 48, alignment: .leading)

                        GeometryReader { geo in
                            RoundedRectangle(cornerRadius: 3, style: .continuous)
                                .fill(Palette.navy.opacity(0.85))
                                .frame(width: max(geo.size.width * stat.fraction, 3))
                                .frame(maxHeight: .infinity, alignment: .center)
                        }
                        .frame(height: 8)

                        Text("\(stat.count)")
                            .font(Type.figureSmall)
                            .foregroundStyle(Palette.inkSecondary)
                            .frame(width: 22, alignment: .trailing)
                    }
                    .padding(.vertical, Space.m)
                    .accessibilityElement(children: .combine)
                    .accessibilityLabel("\(stat.year): \(stat.count) journeys")

                    if stat.year != yearStats.last?.year {
                        Hairline()
                    }
                }
            }
            .padding(.horizontal, Space.l)
            .padding(.vertical, Space.xs)
            .cardSurface()

            Text("The comparison is between your own years. There is no global leaderboard: how many countries someone else has seen does not measure your archive.")
                .font(Type.caption)
                .foregroundStyle(Palette.inkTertiary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var yearStats: [(year: String, count: Int, fraction: Double)] {
        let grouped = Dictionary(grouping: archive.past) { Fmt.year($0.start) }
        let maxCount = Double(grouped.values.map(\.count).max() ?? 1)
        return grouped
            .map { (year: $0.key, count: $0.value.count, fraction: Double($0.value.count) / maxCount) }
            .sorted { $0.year > $1.year }
    }
}

// MARK: - Mode bar

private struct ModeBar: View {
    let mode: TransportMode
    let count: Int
    let total: Int

    var body: some View {
        HStack(spacing: Space.m) {
            ModeGlyph(mode: mode, size: 28)

            VStack(alignment: .leading, spacing: 5) {
                HStack {
                    Text(mode.label)
                        .font(Type.label)
                        .foregroundStyle(Palette.ink)
                    Spacer()
                    Text("\(count)")
                        .font(Type.figureSmall)
                        .foregroundStyle(Palette.inkSecondary)
                }

                GeometryReader { geo in
                    ZStack(alignment: .leading) {
                        Capsule().fill(Palette.sunken)
                        Capsule()
                            .fill(Palette.mode(mode))
                            .frame(width: max(geo.size.width * fraction, 4))
                    }
                }
                .frame(height: 5)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(mode.label): \(count) records")
    }

    private var fraction: Double {
        total > 0 ? Double(count) / Double(total) : 0
    }
}

#Preview {
    AtlasView().environment(Archive())
}
