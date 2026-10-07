import PDFKit
import SwiftUI

/// The year as a book: a PDF made on the phone, to keep or to print. Comes with 777.
///
/// Made here rather than on a server because everything in it is already on the phone, and
/// making it costs nothing — which is the reason the yearly book is a PDF and not a printed
/// one (docs/economics.md). A5, on white, in fixed colours: it is meant for paper, and a book
/// that followed the phone into dark mode would print as a block of ink.
///
/// Every trip of the year is in it, including the ones added by hand: it is the person's
/// own record. The figures follow the rule every shared number follows — only travel backed
/// by a booking is counted — and the book says so where it counts.
enum YearBook {
    /// A5, in points.
    static let pageSize = CGSize(width: 420, height: 595)

    /// Rows on a trip's first page, under its title and map, and on the pages after it.
    static let firstPageRows = 8
    static let laterPageRows = 13

    /// The page's width inside its margins, which is how wide the maps are drawn.
    private static let contentWidth = pageSize.width - 72

    @MainActor
    static func make(journeys: [Journey], year: Int, owner: String, now: Date = .now) async -> URL? {
        let calendar = Calendar.current
        let recap = YearRecap(journeys: journeys, year: year, now: now, calendar: calendar)
        let trips = journeys
            .filter { calendar.component(.year, from: $0.start) == year && $0.end <= now }
            .sorted { $0.start < $1.start }

        // The maps first: each is a request to MapKit, and the pages are drawn after.
        let coverMap = await BookMap.image(for: recap.summary, size: CGSize(width: contentWidth, height: 230))
        var pages: [AnyView] = [
            AnyView(BookCover(year: year, owner: owner, summary: recap.summary, map: coverMap)),
            AnyView(BookFigures(recap: recap)),
        ]
        for trip in trips {
            let summary = TravelSummary(journeys: [trip])
            let map = summary.legs.isEmpty
                ? nil
                : await BookMap.image(for: summary, size: CGSize(width: contentWidth, height: 150))
            let items = trip.items.sorted { $0.start < $1.start }
            let chunks = items.chunked(first: firstPageRows, rest: laterPageRows)
            for (index, chunk) in chunks.enumerated() {
                pages.append(AnyView(BookTrip(journey: trip, items: chunk, continued: index > 0, map: map)))
            }
            // How it was, when the person has said: on a page of its own, so a long note
            // never pushes the itinerary off the paper.
            if trip.review != nil || !(trip.note ?? "").isEmpty {
                pages.append(AnyView(BookReview(journey: trip)))
            }
        }
        pages.append(AnyView(BookClosing(owner: owner, made: now, handAdded: recap.summary.handAdded)))

        let url = FileManager.default.temporaryDirectory.appending(path: "TREYN \(year).pdf")
        var box = CGRect(origin: .zero, size: pageSize)
        guard let pdf = CGContext(url as CFURL, mediaBox: &box, nil) else { return nil }
        for (index, content) in pages.enumerated() {
            let renderer = ImageRenderer(content: BookPage(year: year, number: index + 1, isCover: index == 0) { content })
            renderer.proposedSize = ProposedViewSize(pageSize)
            renderer.render { _, draw in
                pdf.beginPDFPage(nil)
                draw(pdf)
                pdf.endPDFPage()
            }
        }
        pdf.closePDF()
        return url
    }
}

/// Colours for paper, not for a screen.
private enum Ink {
    static let text = Color(hex: 0x17191C)
    static let secondary = Color(hex: 0x5B6068)
    static let tertiary = Color(hex: 0x8A8F96)
    static let accent = Color(hex: 0x17365E)
    static let rule = Color(hex: 0xE3DED4)
}

// MARK: - Pages

/// One A5 page: margins, white paper, and a running foot on everything but the cover.
private struct BookPage<Content: View>: View {
    let year: Int
    let number: Int
    let isCover: Bool
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            content
            Spacer(minLength: 0)
            if !isCover {
                HStack {
                    Text("TREYN · \(String(year))")
                        .tracking(2)
                    Spacer()
                    Text("\(number)")
                }
                .font(.system(size: 8, weight: .medium))
                .foregroundStyle(Ink.tertiary)
            }
        }
        .padding(.horizontal, 36)
        .padding(.vertical, 34)
        .frame(width: YearBook.pageSize.width, height: YearBook.pageSize.height, alignment: .topLeading)
        .background(Color.white)
        .environment(\.colorScheme, .light)
    }
}

private struct BookCover: View {
    let year: Int
    let owner: String
    let summary: TravelSummary
    /// Apple's map with the year's routes; nil without a connection.
    let map: UIImage?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("TREYN")
                .font(.system(size: 11, weight: .semibold, design: .serif))
                .tracking(5)
                .foregroundStyle(Ink.accent)

            Spacer(minLength: 40)

            Text(String(year))
                .font(.system(size: 88, weight: .semibold, design: .serif))
                .foregroundStyle(Ink.text)
                .minimumScaleFactor(0.5)
            Text("A year of travel")
                .font(.system(size: 20, design: .serif))
                .foregroundStyle(Ink.secondary)
            Text(owner)
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(Ink.tertiary)
                .padding(.top, 10)

            Group {
                if let map {
                    Image(uiImage: map)
                        .resizable()
                        .clipShape(RoundedRectangle(cornerRadius: 8))
                } else {
                    RouteMapView(summary: summary, design: .paper)
                }
            }
            .frame(height: 230)
            .padding(.top, 36)
        }
    }
}

private struct BookFigures: View {
    let recap: YearRecap

    var body: some View {
        let summary = recap.summary
        VStack(alignment: .leading, spacing: 22) {
            Text("The year")
                .font(.system(size: 26, weight: .semibold, design: .serif))
                .foregroundStyle(Ink.text)

            Grid(alignment: .leading, horizontalSpacing: 36, verticalSpacing: 18) {
                GridRow {
                    figure("\(summary.journeys)", summary.journeys == 1 ? "trip" : "trips")
                    figure("\(summary.countries)", summary.countries == 1 ? "country" : "countries")
                }
                GridRow {
                    figure(Fmt.distance(kilometres: summary.kilometres), "travelled")
                    figure("\(summary.nights)", summary.nights == 1 ? "night away" : "nights away")
                }
            }

            if !recap.newCountries.isEmpty {
                fact("First time in", recap.newCountries.joined(separator: ", "))
            }
            if let trip = recap.longestTrip {
                fact("Longest trip", trip.nights > 0
                     ? "\(trip.title), \(trip.nights) \(trip.nights == 1 ? "night" : "nights")"
                     : "\(trip.title), \(Fmt.distance(kilometres: trip.kilometres))")
            }
            if !recap.distanceByMode.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    Text("By mode")
                        .font(.system(size: 9, weight: .semibold))
                        .tracking(1.5)
                        .textCase(.uppercase)
                        .foregroundStyle(Ink.tertiary)
                    ForEach(Array(recap.distanceByMode.enumerated()), id: \.offset) { _, entry in
                        HStack {
                            Text(entry.mode.label)
                            Spacer()
                            Text(Fmt.distance(kilometres: entry.kilometres)).monospacedDigit()
                        }
                        .font(.system(size: 11))
                        .foregroundStyle(Ink.text)
                        Rectangle().fill(Ink.rule).frame(height: 0.5)
                    }
                }
            }

            Text(summary.handAdded == 0
                 ? "Figures count travel backed by a booking. Distances are great-circle."
                 : "Figures count travel backed by a booking; the \(summary.handAdded) \(summary.handAdded == 1 ? "record" : "records") added by hand are in the book but not in the figures. Distances are great-circle.")
                .font(.system(size: 8))
                .foregroundStyle(Ink.tertiary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func figure(_ value: String, _ label: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(value)
                .font(.system(size: 30, weight: .semibold, design: .serif).monospacedDigit())
                .foregroundStyle(Ink.text)
            Text(label)
                .font(.system(size: 10, weight: .medium))
                .foregroundStyle(Ink.secondary)
        }
    }

    private func fact(_ title: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
                .font(.system(size: 9, weight: .semibold))
                .tracking(1.5)
                .textCase(.uppercase)
                .foregroundStyle(Ink.tertiary)
            Text(value)
                .font(.system(size: 13, weight: .medium))
                .foregroundStyle(Ink.text)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

/// A trip: its name, its dates, its lines on a map, and every record in it.
private struct BookTrip: View {
    let journey: Journey
    let items: [JourneyItem]
    let continued: Bool
    /// Apple's map with this trip's route; nil without a connection.
    let map: UIImage?

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 3) {
                Text(continued ? "\(journey.title), continued" : journey.title)
                    .font(.system(size: continued ? 15 : 24, weight: .semibold, design: .serif))
                    .foregroundStyle(Ink.text)
                    .lineLimit(2)
                    .minimumScaleFactor(0.7)
                if !continued {
                    Text(Fmt.dateRange(journey.start, journey.end))
                        .font(.system(size: 11))
                        .foregroundStyle(Ink.secondary)
                }
            }

            if !continued {
                let summary = TravelSummary(journeys: [journey])
                if let map {
                    Image(uiImage: map)
                        .resizable()
                        .frame(height: 150)
                        .clipShape(RoundedRectangle(cornerRadius: 8))
                } else if !summary.legs.isEmpty {
                    RouteMapView(summary: summary, design: .paper)
                        .frame(height: 150)
                        .background(Ink.rule.opacity(0.25), in: RoundedRectangle(cornerRadius: 8))
                }
            }

            VStack(alignment: .leading, spacing: 0) {
                ForEach(items) { item in
                    row(item)
                    Rectangle().fill(Ink.rule).frame(height: 0.5)
                }
            }
        }
    }

    @ViewBuilder
    private func row(_ item: JourneyItem) -> some View {
        switch item {
        case .segment(let leg):
            line(
                symbol: leg.mode.symbol,
                title: "\(leg.origin.shortLabel) → \(leg.destination.shortLabel)"
                    + (leg.serviceCode.map { "  \($0)" } ?? ""),
                detail: [
                    Fmt.dayMonth(leg.departure, in: leg.departureTimezone),
                    "\(Fmt.time(leg.departure, in: leg.departureTimezone)) – \(Fmt.time(leg.arrival, in: leg.arrivalTimezone))",
                    leg.carrier.isEmpty ? nil : leg.carrier,
                    CabinClass(wire: leg.cabinClass)?.displayName,
                ].compactMap { $0 }.joined(separator: " · "),
                byHand: leg.evidence == .selfReported,
            )
        case .stay(let stay):
            line(
                symbol: TransportMode.stay.symbol,
                title: stay.property,
                detail: [
                    stay.place.city,
                    "\(Fmt.stayDay(stay.checkIn)) – \(Fmt.stayDay(stay.checkOut))",
                    "\(stay.nights) \(stay.nights == 1 ? "night" : "nights")",
                ].joined(separator: " · "),
                byHand: stay.evidence == .selfReported,
            )
        }
    }

    private func line(symbol: String, title: String, detail: String, byHand: Bool) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Image(systemName: symbol)
                .font(.system(size: 10, weight: .semibold))
                .foregroundStyle(Ink.accent)
                .frame(width: 14)
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(Ink.text)
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
                Text(byHand ? "\(detail) · added by hand" : detail)
                    .font(.system(size: 9.5))
                    .foregroundStyle(Ink.secondary)
                    .lineLimit(2)
            }
        }
        .padding(.vertical, 7)
    }
}

/// The trip in the person's own words: three ratings and the note they kept.
private struct BookReview: View {
    let journey: Journey

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("\(journey.title), how it was")
                .font(.system(size: 15, weight: .semibold, design: .serif))
                .foregroundStyle(Ink.text)
                .lineLimit(2)
                .minimumScaleFactor(0.7)

            if let review = journey.review {
                VStack(alignment: .leading, spacing: 6) {
                    if let value = review.trip { rating("The trip", value) }
                    if let value = review.stay { rating("The stay", value) }
                    if let value = review.travel { rating("The travel", value) }
                }
            }

            if let note = journey.note, !note.isEmpty {
                Text(note)
                    .font(.system(size: 12, design: .serif))
                    .foregroundStyle(Ink.text)
                    .lineSpacing(3)
                    .lineLimit(30)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func rating(_ label: String, _ value: Int) -> some View {
        HStack(spacing: 10) {
            Text(label)
                .font(.system(size: 11))
                .foregroundStyle(Ink.secondary)
                .frame(width: 72, alignment: .leading)
            Text(String(repeating: "★", count: value) + String(repeating: "☆", count: 5 - value))
                .font(.system(size: 12))
                .foregroundStyle(Ink.accent)
        }
        .accessibilityElement(children: .combine)
    }
}

private struct BookClosing: View {
    let owner: String
    let made: Date
    let handAdded: Int

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Kept by \(owner)")
                .font(.system(size: 18, design: .serif))
                .foregroundStyle(Ink.text)
            Text("Made with TREYN on \(Fmt.fullDate(made)), from the bookings in the archive.")
                .font(.system(size: 10))
                .foregroundStyle(Ink.secondary)
                .fixedSize(horizontal: false, vertical: true)
            Text("treyn.app")
                .font(.system(size: 10, weight: .semibold))
                .foregroundStyle(Ink.accent)
                .padding(.top, 6)
        }
        // Set two-thirds down the page, well clear of the running foot.
        .padding(.top, 300)
    }
}

private extension Array {
    /// The first `first` elements, then runs of `rest`. Never empty for a non-empty array.
    func chunked(first: Int, rest: Int) -> [[Element]] {
        guard !isEmpty else { return [[]] }
        var chunks = [Array(prefix(first))]
        var index = first
        while index < count {
            chunks.append(Array(self[index..<Swift.min(index + rest, count)]))
            index += rest
        }
        return chunks
    }
}

// MARK: - Preview

/// The finished book on screen, with the share sheet one tap away: save it to Files,
/// print it, send it.
struct YearBookPreview: View {
    let url: URL
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            PDFPages(url: url)
                .ignoresSafeArea(edges: .bottom)
                .navigationTitle(url.deletingPathExtension().lastPathComponent)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) {
                        Button("Close") { dismiss() }
                    }
                    ToolbarItem(placement: .topBarTrailing) {
                        ShareLink(item: url) {
                            Image(systemName: "square.and.arrow.up")
                        }
                        .accessibilityLabel("Share the book")
                    }
                }
        }
    }
}

private struct PDFPages: UIViewRepresentable {
    let url: URL

    func makeUIView(context: Context) -> PDFView {
        let view = PDFView()
        view.autoScales = true
        view.displayMode = .singlePageContinuous
        view.displaysPageBreaks = true
        view.backgroundColor = .secondarySystemBackground
        view.document = PDFDocument(url: url)
        return view
    }

    func updateUIView(_ view: PDFView, context: Context) {}
}
