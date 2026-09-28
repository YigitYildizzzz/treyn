import SwiftUI

/// The look of a share card. Night is on every plan; the others come with Plus.
enum CardDesign: String, CaseIterable, Identifiable {
    case night, paper, brass

    var id: Self { self }
    var isPlus: Bool { self != .night }

    var name: LocalizedStringKey {
        switch self {
        case .night: "Night"
        case .paper: "Paper"
        case .brass: "Brass"
        }
    }

    // Fixed colours, not the app's adaptive ones: a card is an image that leaves the
    // phone, and it has to look the same in whoever's feed it lands.
    var background: Color {
        switch self {
        case .night: Color(hex: 0x0F1B2D)
        case .paper: Color(hex: 0xF6F1E8)
        case .brass: Color(hex: 0x123328)
        }
    }

    var ink: Color {
        switch self {
        case .paper: Color(hex: 0x17191C)
        default: Color(hex: 0xF5F1EA)
        }
    }

    var secondary: Color { ink.opacity(0.62) }

    var accent: Color {
        switch self {
        case .night: Color(hex: 0x9FBBE4)
        case .paper: Color(hex: 0x17365E)
        case .brass: Color(hex: 0xD0A053)
        }
    }
}

/// A shareable card: the lines of somebody's travel and what it adds up to.
///
/// Laid out at 360 × 450 points and rendered at three times that, 1080 × 1350 — the
/// portrait shape feeds show at full size. Nothing on it identifies a booking: no dates
/// finer than a year, no references, no seats.
struct ShareCardView: View {
    let summary: TravelSummary
    let title: String
    let design: CardDesign

    static let size = CGSize(width: 360, height: 450)

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .firstTextBaseline) {
                Text("TREYN")
                    .font(.system(size: 13, weight: .semibold, design: .serif))
                    .tracking(4)
                    .foregroundStyle(design.accent)
                Spacer()
                if let span = yearSpan {
                    Text(span)
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(design.secondary)
                }
            }

            RouteMapView(summary: summary, design: design)
                .frame(height: 170)

            Text(title)
                .font(.system(size: 28, weight: .semibold, design: .serif))
                .foregroundStyle(design.ink)
                .lineLimit(2)
                .minimumScaleFactor(0.7)

            HStack(alignment: .top, spacing: 18) {
                figure("\(summary.journeys)", summary.journeys == 1 ? "trip" : "trips")
                figure("\(summary.countries)", summary.countries == 1 ? "country" : "countries")
                figure(Fmt.distance(kilometres: summary.kilometres), "travelled")
                if summary.nights > 0 {
                    figure("\(summary.nights)", summary.nights == 1 ? "night" : "nights")
                }
            }

            HStack(spacing: 8) {
                ForEach(summary.modes) { mode in
                    Image(systemName: mode.symbol)
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(design.accent)
                }
            }

            Spacer(minLength: 0)

            HStack(alignment: .lastTextBaseline) {
                Text(footnote)
                    .font(.system(size: 9))
                    .foregroundStyle(design.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 8)
                Text("treyn.app")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(design.ink)
            }
        }
        .padding(24)
        .frame(width: Self.size.width, height: Self.size.height, alignment: .topLeading)
        .background(design.background)
    }

    private var yearSpan: String? {
        guard let first = summary.firstYear, let last = summary.lastYear else { return nil }
        return first == last ? String(first) : "\(first)–\(last)"
    }

    /// Said on the card, because a figure that quietly leaves things out is one somebody
    /// will quote as the whole story.
    private var footnote: String {
        summary.handAdded == 0
            ? "Great-circle distance. Counted from bookings."
            : "Great-circle distance. Counted from bookings; \(summary.handAdded) added by hand shown on the map only."
    }

    private func figure(_ value: String, _ label: String) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(value)
                .font(.system(size: 22, weight: .semibold).monospacedDigit())
                .foregroundStyle(design.ink)
            Text(label)
                .font(.system(size: 10, weight: .medium))
                .foregroundStyle(design.secondary)
        }
    }

    /// The card as an image, at the size feeds show it.
    @MainActor
    static func render(summary: TravelSummary, title: String, design: CardDesign) -> UIImage? {
        let renderer = ImageRenderer(content: ShareCardView(summary: summary, title: title, design: design))
        renderer.scale = 3
        return renderer.uiImage
    }
}

/// Places as dots and legs as arcs, on a plain projection fitted to wherever this person
/// has been — not a world map with Europe as a speck in the middle.
struct RouteMapView: View {
    let summary: TravelSummary
    let design: CardDesign

    var body: some View {
        Canvas { context, size in
            let points = summary.places.map { CGPoint(x: $0.longitude, y: $0.latitude) }
            guard !points.isEmpty else { return }

            // Longitude shrinks towards the poles; scaling it by the middle latitude keeps
            // Scandinavia from looking as wide as Africa.
            let midLatitude = (points.map(\.y).max()! + points.map(\.y).min()!) / 2
            let squeeze = max(cos(midLatitude * .pi / 180), 0.2)
            let xs = points.map { $0.x * squeeze }
            let ys = points.map(\.y)
            let spanX = max((xs.max()! - xs.min()!), 2)
            let spanY = max((ys.max()! - ys.min()!), 2)
            let inset: CGFloat = 14
            let scale = min((size.width - 2 * inset) / spanX, (size.height - 2 * inset) / spanY)
            let centreX = (xs.max()! + xs.min()!) / 2
            let centreY = (ys.max()! + ys.min()!) / 2

            func project(_ place: Place) -> CGPoint {
                CGPoint(
                    x: size.width / 2 + (place.longitude * squeeze - centreX) * scale,
                    y: size.height / 2 - (place.latitude - centreY) * scale,
                )
            }

            for leg in summary.legs {
                let a = project(leg.from)
                let b = project(leg.to)
                let mid = CGPoint(x: (a.x + b.x) / 2, y: (a.y + b.y) / 2)
                let dx = b.x - a.x
                let dy = b.y - a.y
                // Bowed a little, like a flight path, so overlapping routes stay readable.
                let control = CGPoint(x: mid.x - dy * 0.18, y: mid.y + dx * 0.18)
                var path = Path()
                path.move(to: a)
                path.addQuadCurve(to: b, control: control)
                context.stroke(path, with: .color(design.accent.opacity(0.55)), lineWidth: 1.2)
            }

            for place in summary.places {
                let p = project(place)
                context.fill(
                    Path(ellipseIn: CGRect(x: p.x - 2.5, y: p.y - 2.5, width: 5, height: 5)),
                    with: .color(design.accent),
                )
            }
        }
        .overlay {
            if summary.places.isEmpty {
                Text("Your first trip will draw itself here.")
                    .font(.system(size: 11))
                    .foregroundStyle(design.secondary)
            }
        }
    }
}
