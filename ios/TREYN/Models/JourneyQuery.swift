import Foundation

/// Finding a trip in the archive: free-text search for everyone, filters with Plus.
///
/// Both run on the phone, over the archive the list already loaded — so they are instant,
/// and they work on a plane with the rest of the cached archive.
nonisolated struct JourneyFilter: Equatable, Sendable {
    enum Records: String, CaseIterable, Sendable {
        case any
        /// Every record on the trip stands on a booking.
        case documented
        /// At least one record was typed in by hand.
        case byHand
    }

    var year: Int?
    var mode: TransportMode?
    var country: String?
    var records: Records = .any

    var isActive: Bool { year != nil || mode != nil || country != nil || records != .any }
}

nonisolated extension Journey {
    /// Every word typed must appear somewhere on the trip — its name, a city, an airport
    /// code, a country, an operator, a flight or train number, a hotel. So "tk edinburgh"
    /// finds the Turkish Airlines trip to Edinburgh, and not every trip that has either.
    func matches(search: String) -> Bool {
        let words = search.split(whereSeparator: \.isWhitespace).map(String.init)
        guard !words.isEmpty else { return true }
        let haystack = searchableText
        return words.allSatisfy { word in haystack.contains { $0.localizedStandardContains(word) } }
    }

    private var searchableText: [String] {
        var fields: [String] = [title]
        for place in places {
            fields.append(place.city)
            fields.append(place.country)
            if let code = place.code { fields.append(code) }
        }
        for item in items {
            switch item {
            case .segment(let segment):
                fields.append(segment.carrier)
                if let code = segment.serviceCode { fields.append(code) }
                fields.append(segment.mode.label)
            case .stay(let stay):
                fields.append(stay.property)
                if let room = stay.roomType { fields.append(room) }
            }
        }
        return fields
    }

    func matches(_ filter: JourneyFilter, calendar: Calendar = .current) -> Bool {
        if let year = filter.year {
            // A trip over New Year belongs to both years it touches.
            let first = calendar.component(.year, from: start)
            let last = calendar.component(.year, from: end)
            guard (first...last).contains(year) else { return false }
        }
        if let mode = filter.mode, !modes.contains(mode) { return false }
        if let country = filter.country, !countries.contains(country) { return false }
        switch filter.records {
        case .any: break
        case .documented: guard evidence >= .documentSupported else { return false }
        case .byHand: guard items.contains(where: { $0.source == .manual }) else { return false }
        }
        return true
    }
}
