import CoreLocation
import Foundation

/// What a share card and the yearly recap say, worked out from the archive.
///
/// Two rules decide every figure. Only travel that has happened counts — a flight next
/// week is not kilometres flown. And **only records backed by a booking are counted**: a
/// card is shown to other people, and a number anybody could inflate by typing in trips
/// they never took would make every card worth less, including the honest ones. Trips
/// added by hand are still drawn on the map — it is the person's map — and the card says
/// how many were left out of the figures.
nonisolated struct TravelSummary: Sendable {
    let journeys: Int
    let countries: Int
    let kilometres: Double
    let nights: Int
    let modes: [TransportMode]
    /// Past records typed in by hand: drawn on the map, left out of every figure above.
    let handAdded: Int
    /// Located places and the legs between them, for the map. Everything travelled,
    /// hand-added included.
    let places: [Place]
    let legs: [Leg]
    /// First and last year of travel in this summary.
    let firstYear: Int?
    let lastYear: Int?

    nonisolated struct Leg: Sendable {
        let from: Place
        let to: Place
        let mode: TransportMode
    }

    init(journeys all: [Journey], year: Int? = nil, now: Date = .now, calendar: Calendar = .current) {
        let items = all
            .flatMap(\.items)
            .filter { $0.end <= now }
            .filter { year == nil || calendar.component(.year, from: $0.start) == year }
        let backed = items.filter { $0.evidence >= .documentSupported }

        journeys = all.filter { journey in
            journey.items.contains { item in
                item.end <= now && item.evidence >= .documentSupported
                    && (year == nil || calendar.component(.year, from: item.start) == year)
            }
        }.count
        countries = Set(backed.flatMap(\.places).map(\.country).filter { !$0.isEmpty }).count
        kilometres = backed.reduce(0) { total, item in
            guard case .segment(let segment) = item else { return total }
            return total + Self.kilometres(segment.origin, segment.destination)
        }
        nights = backed.reduce(0) { total, item in
            if case .stay(let stay) = item { return total + stay.nights }
            return total
        }
        let used = Set(backed.map(\.mode))
        modes = TransportMode.allCases.filter { used.contains($0) }
        handAdded = items.filter { $0.evidence == .selfReported }.count

        var seen = Set<String>()
        places = items.flatMap(\.places).filter { $0.isLocated && seen.insert($0.id).inserted }
        legs = items.compactMap { item in
            guard case .segment(let segment) = item,
                  segment.origin.isLocated, segment.destination.isLocated else { return nil }
            return Leg(from: segment.origin, to: segment.destination, mode: segment.mode)
        }
        let years = items.map { calendar.component(.year, from: $0.start) }
        firstYear = years.min()
        lastYear = years.max()
    }

    static func kilometres(_ a: Place, _ b: Place) -> Double {
        CLLocation(latitude: a.latitude, longitude: a.longitude)
            .distance(from: CLLocation(latitude: b.latitude, longitude: b.longitude)) / 1000
    }
}

/// A year, added up — the recap's extra facts on top of the summary.
nonisolated struct YearRecap: Sendable {
    let year: Int
    let summary: TravelSummary
    /// Countries reached for the first time this year, backed by a booking.
    let newCountries: [String]
    /// Kilometres by mode, backed records only, largest first.
    let distanceByMode: [(mode: TransportMode, kilometres: Double)]
    /// The trip with the most nights, or the longest distance when nobody stayed anywhere.
    let longestTrip: (title: String, nights: Int, kilometres: Double)?

    init(journeys: [Journey], year: Int, now: Date = .now, calendar: Calendar = .current) {
        self.year = year
        summary = TravelSummary(journeys: journeys, year: year, now: now, calendar: calendar)

        let backedItems = journeys.flatMap(\.items)
            .filter { $0.end <= now && $0.evidence >= .documentSupported }
        let before = Set(backedItems
            .filter { calendar.component(.year, from: $0.start) < year }
            .flatMap(\.places).map(\.country))
        let during = backedItems.filter { calendar.component(.year, from: $0.start) == year }
        newCountries = Array(Set(during.flatMap(\.places).map(\.country))
            .subtracting(before)
            .filter { !$0.isEmpty })
            .sorted()

        var byMode: [TransportMode: Double] = [:]
        for item in during {
            guard case .segment(let segment) = item else { continue }
            byMode[segment.mode, default: 0] += TravelSummary.kilometres(segment.origin, segment.destination)
        }
        distanceByMode = byMode.map { (mode: $0.key, kilometres: $0.value) }
            .sorted { $0.kilometres > $1.kilometres }

        let trips = journeys.filter { journey in
            calendar.component(.year, from: journey.start) == year && journey.end <= now
                && journey.evidence >= .documentSupported
        }
        longestTrip = trips
            .max { ($0.nights, $0.greatCircleKilometres) < ($1.nights, $1.greatCircleKilometres) }
            .map { (title: $0.title, nights: $0.nights, kilometres: $0.greatCircleKilometres) }
    }
}
