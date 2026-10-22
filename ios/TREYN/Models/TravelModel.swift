import Foundation
import CoreLocation

// MARK: - Transport modes

nonisolated enum TransportMode: String, CaseIterable, Identifiable, Hashable, Codable {
    case flight, train, bus, ferry, stay

    var id: String { rawValue }

    var symbol: String {
        switch self {
        case .flight: "airplane"
        case .train:  "tram.fill"
        case .bus:    "bus.fill"
        case .ferry:  "ferry.fill"
        case .stay:   "bed.double.fill"
        }
    }

    var label: String {
        switch self {
        case .flight: String(localized: "Flight", comment: "Transport mode")
        case .train:  String(localized: "Train", comment: "Transport mode")
        case .bus:    String(localized: "Bus", comment: "Transport mode")
        case .ferry:  String(localized: "Ferry", comment: "Transport mode")
        case .stay:   String(localized: "Stay", comment: "Transport mode: a hotel or other accommodation")
        }
    }
}

// MARK: - Evidence

/// How strongly a record is backed up.
///
/// This is the white paper's central discipline made into a type: a booking is not proof
/// that a journey happened, and the interface must never quietly promote one into the other.
/// A high-value perk should demand `.providerConfirmed`; a personal archive entry is happy
/// with `.selfReported`.
nonisolated enum EvidenceLevel: Int, Comparable, Codable {
    case selfReported = 0
    case documentSupported = 1
    case providerConfirmed = 2

    static func < (a: EvidenceLevel, b: EvidenceLevel) -> Bool { a.rawValue < b.rawValue }

    var label: String {
        switch self {
        case .selfReported:      String(localized: "Your own record", comment: "Evidence level")
        case .documentSupported: String(localized: "Documented", comment: "Evidence level")
        case .providerConfirmed: String(localized: "Provider confirmed", comment: "Evidence level")
        }
    }

    var symbol: String {
        switch self {
        case .selfReported:      "pencil"
        case .documentSupported: "doc.text"
        case .providerConfirmed: "checkmark.seal.fill"
        }
    }
}

/// Where a record came from. Shown to the user on demand, never forced on them.
nonisolated enum ImportSource: String, Codable {
    case manual, document, forwardedEmail, connectedAccount

    var label: String {
        switch self {
        case .manual:           String(localized: "Added manually", comment: "Where a record came from")
        case .document:         String(localized: "From a document", comment: "Where a record came from")
        case .forwardedEmail:   String(localized: "From a forwarded email", comment: "Where a record came from")
        case .connectedAccount: String(localized: "From a connected account", comment: "Where a record came from")
        }
    }

    var symbol: String {
        switch self {
        case .manual:           "hand.draw"
        case .document:         "doc.fill"
        case .forwardedEmail:   "envelope.fill"
        case .connectedAccount: "link"
        }
    }
}

// MARK: - Places

nonisolated struct Place: Hashable, Codable, Identifiable {
    var city: String
    /// IATA code, station code, or nil when the source didn't give one.
    var code: String?
    var country: String
    var latitude: Double
    var longitude: Double
    /// The station or port within the city, for a leg on the ground or the water:
    /// "Shin-Osaka" in Osaka. The city stays the town, so the map and the counts do too.
    var station: String? = nil
    /// False when the server had no coordinates for this place.
    ///
    /// A record whose place cannot be located is still a record: the person confirmed it,
    /// and it belongs in their timeline whether or not the map can draw it. Dropping it
    /// to keep the map tidy loses their data, so the map filters instead.
    var isLocated: Bool = true

    var id: String { "\(city)-\(code ?? "")-\(station ?? "")" }
    var coordinate: CLLocationCoordinate2D { .init(latitude: latitude, longitude: longitude) }

    /// What to show on a route line: the code when there is one, otherwise the city.
    var shortLabel: String { code ?? city }
}

// MARK: - Journey items

/// One leg of a journey. Scheduled and actual times are separate fields because
/// conflating them is how a travel app starts lying about durations.
nonisolated struct Segment: Identifiable, Hashable, Codable {
    var id = UUID()
    var mode: TransportMode
    var origin: Place
    var destination: Place
    var scheduledDeparture: Date
    var scheduledArrival: Date
    /// The zones the two ends of this leg are in.
    ///
    /// A flight departs at 07:15 in Istanbul and lands at 09:45 in Edinburgh, and those
    /// are the two numbers on the ticket. Rendering either one in the reader's own zone
    /// gives a time that is technically the same instant and useless to the person
    /// catching it. Nil for records filed before the server sent these, which fall back
    /// to the device.
    var departureTimezone: String?
    var arrivalTimezone: String?
    /// What this record said before the traveller corrected it. Empty for most records.
    var amendments: [AmendmentDTO] = []
    /// What it cost. Nil until somebody says.
    var payment: PaymentDTO?
    /// How you travelled, and on what. All three come off the booking and are lost the
    /// day the email is deleted, which is what makes them worth keeping.
    var cabinClass: String?
    var fareBrand: String?
    var aircraftRegistration: String?
    var actualDeparture: Date?
    var actualArrival: Date?
    var carrier: String
    /// Flight number, train number, service name.
    var serviceCode: String?
    var evidence: EvidenceLevel
    var source: ImportSource
    /// Field names the parser wasn't confident about. Surfaced in review, never silently accepted.
    var uncertainFields: Set<String> = []
    /// The times are a guess nobody gave: shown as approximate, with no duration, because
    /// "19 hr 30 min" worked out from two guesses reads as a schedule. Optional so a saved
    /// archive from before still opens.
    var timesGuessed: Bool? = nil
    /// Where the person sat: "14A", a train's coach, and window, aisle, a ferry cabin.
    /// Optional so a saved archive from before still opens.
    var seat: String? = nil
    var coach: String? = nil
    var seatPosition: String? = nil

    /// "Seat 14A · Window", "Coach 7 · Seat 61 · Aisle", "Cabin 5012" — or nothing.
    var seatLine: String? {
        let position = SeatPosition(rawValue: seatPosition ?? "")
        var parts: [String] = []
        if let coach, !coach.isEmpty { parts.append(String(localized: "Coach \(coach)")) }
        if let seat, !seat.isEmpty {
            parts.append(position == .cabin
                ? String(localized: "Cabin \(seat)")
                : String(localized: "Seat \(seat)"))
        }
        if let position, !(position == .cabin && seat?.isEmpty == false) {
            parts.append(position.displayName)
        }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    var departure: Date { actualDeparture ?? scheduledDeparture }
    var arrival: Date { actualArrival ?? scheduledArrival }
    var duration: TimeInterval { arrival.timeIntervalSince(departure) }
    var didRunLate: Bool {
        guard let actualArrival else { return false }
        return actualArrival.timeIntervalSince(scheduledArrival) > 300
    }
}

nonisolated struct Stay: Identifiable, Hashable, Codable {
    var id = UUID()
    var property: String
    var place: Place
    /// Local calendar dates — a hotel check-in has no meaningful UTC instant.
    var checkIn: Date
    var checkOut: Date
    /// The hotel's own zone, so "checked in on the 2nd" means the 2nd where the hotel is.
    var timezone: String?
    var amendments: [AmendmentDTO] = []
    var payment: PaymentDTO?
    /// "Premium King Suite" — a stay's equivalent of a cabin class.
    var roomType: String?
    var evidence: EvidenceLevel
    var source: ImportSource
    var uncertainFields: Set<String> = []

    var nights: Int {
        Calendar.current.dateComponents([.day], from: checkIn, to: checkOut).day ?? 0
    }
}

/// A journey is a sequence of these. An enum rather than a protocol because the set is
/// closed and exhaustive switching is exactly what the timeline rendering wants.
/// How somebody travelled, for reading.
///
/// The server normalises the document's wording ("ECONOMY", "Ekonomi", "2. Mevki") down to
/// these; the operator's own name for the fare is kept separately and shown beside it,
/// because "EcoFly" is a fact about the ticket that the normalised value cannot carry.
nonisolated enum CabinClass: String, Sendable {
    case economy, premiumEconomy = "premium_economy", business, first, sleeper, standard

    init?(wire: String?) {
        guard let wire, let value = CabinClass(rawValue: wire) else { return nil }
        self = value
    }

    var displayName: String {
        switch self {
        case .economy:        "Economy"
        case .premiumEconomy: "Premium Economy"
        case .business:       "Business"
        case .first:          "First"
        case .sleeper:        "Sleeper"
        case .standard:       "Standard"
        }
    }

    /// Only the classes somebody chose and paid more for are worth a colour. Marking
    /// economy would put a badge on almost every record, which is the same as marking
    /// nothing.
    var isPremium: Bool {
        switch self {
        case .business, .first, .premiumEconomy: true
        case .economy, .sleeper, .standard:      false
        }
    }
}

/// Where in the vehicle a seat is. The choices depend on the vehicle: an aircraft has a
/// middle seat, a train or a coach has a window and an aisle, a ferry has cabins and decks.
nonisolated enum SeatPosition: String, Sendable, CaseIterable, Identifiable {
    case window, middle, aisle, cabin, deck

    var id: String { rawValue }

    var displayName: String {
        switch self {
        case .window: String(localized: "Window")
        case .middle: String(localized: "Middle")
        case .aisle: String(localized: "Aisle")
        case .cabin: String(localized: "Cabin")
        case .deck: String(localized: "Deck")
        }
    }

    static func choices(for mode: TransportMode) -> [SeatPosition] {
        switch mode {
        case .flight: [.window, .middle, .aisle]
        case .ferry: [.cabin, .deck, .window, .aisle]
        default: [.window, .aisle]
        }
    }
}

nonisolated enum JourneyItem: Identifiable, Hashable, Codable {
    case segment(Segment)
    case stay(Stay)

    var id: UUID {
        switch self {
        case .segment(let s): s.id
        case .stay(let s):    s.id
        }
    }

    var mode: TransportMode {
        switch self {
        case .segment(let s): s.mode
        case .stay:           .stay
        }
    }

    /// What this record used to say. Empty for a record nobody has corrected.
    var amendments: [AmendmentDTO] {
        switch self {
        case .segment(let s): s.amendments
        case .stay(let s):    s.amendments
        }
    }

    var payment: PaymentDTO? {
        switch self {
        case .segment(let s): s.payment
        case .stay(let s):    s.payment
        }
    }

    var start: Date {
        switch self {
        case .segment(let s): s.departure
        case .stay(let s):    s.checkIn
        }
    }

    var end: Date {
        switch self {
        case .segment(let s): s.arrival
        case .stay(let s):    s.checkOut
        }
    }

    /// The days this began and ended on where they happened, for showing; see `Fmt.wallDay`.
    var firstDay: Date {
        switch self {
        case .segment(let s): Fmt.wallDay(s.departure, in: s.departureTimezone)
        case .stay(let s):    s.checkIn
        }
    }

    var lastDay: Date {
        switch self {
        case .segment(let s): Fmt.wallDay(s.arrival, in: s.arrivalTimezone)
        case .stay(let s):    s.checkOut
        }
    }

    /// Where this item sits on the timeline — for ordering only.
    ///
    /// A stay's check-in is a calendar date, not an instant, and the model keeps it that
    /// way on purpose. But ordering a date-only check-in against timed segments drops it
    /// at midnight, which puts the hotel *above* the flight that brought you to the city.
    /// For sorting, a stay is treated as beginning mid-afternoon, which is when check-in
    /// actually happens. The stored date is untouched.
    var timelinePosition: Date {
        switch self {
        case .segment(let s): s.departure
        case .stay(let s):    Calendar.current.date(byAdding: .hour, value: 15, to: s.checkIn) ?? s.checkIn
        }
    }

    var evidence: EvidenceLevel {
        switch self {
        case .segment(let s): s.evidence
        case .stay(let s):    s.evidence
        }
    }

    var source: ImportSource {
        switch self {
        case .segment(let s): s.source
        case .stay(let s):    s.source
        }
    }

    var needsReview: Bool {
        switch self {
        case .segment(let s): !s.uncertainFields.isEmpty
        case .stay(let s):    !s.uncertainFields.isEmpty
        }
    }

    var places: [Place] {
        switch self {
        case .segment(let s): [s.origin, s.destination]
        case .stay(let s):    [s.place]
        }
    }
}

// MARK: - Journey

/// How a trip was, in the person's own words: the trip, the stay and the travel, 1 to 5
/// each. Any of them may be missing — a trip with no hotel has no stay to rate.
nonisolated struct TripReview: Hashable, Codable, Sendable {
    var trip: Int?
    var stay: Int?
    var travel: Int?
    var reviewedAt: Date
}

nonisolated struct Journey: Identifiable, Hashable, Codable {
    var id = UUID()
    var title: String
    var items: [JourneyItem]
    /// Private by default. Sharing is always an explicit choice.
    var isShared: Bool = false
    var note: String?
    /// What the trip cost, in the person's own currency. Nil when nothing on it is priced.
    var total: TripSpendDTO?
    /// How it was, once the person has said. Nil until then.
    var review: TripReview? = nil

    var start: Date { items.map(\.start).min() ?? .now }
    var end: Date { items.map(\.end).max() ?? .now }
    /// The trip's first day where it began, as `Fmt.wallDay` keeps it.
    var firstDay: Date { items.map(\.firstDay).min() ?? start }
    /// "15–23 November", as the days were where the trip happened.
    var dates: String { Fmt.dayRange(firstDay, items.map(\.lastDay).max() ?? end) }
    var isUpcoming: Bool { end > .now }

    var modes: [TransportMode] {
        var seen = Set<TransportMode>()
        return items.compactMap { item in
            seen.insert(item.mode).inserted ? item.mode : nil
        }
    }

    var places: [Place] {
        var seen = Set<String>()
        return items.flatMap(\.places).compactMap { seen.insert($0.id).inserted ? $0 : nil }
    }

    /// Countries named on the trip. A place whose country is unknown is left out rather
    /// than counted as a country called "".
    var countries: Set<String> { Set(places.map(\.country).filter { !$0.isEmpty }) }

    var nights: Int {
        items.reduce(0) { total, item in
            if case .stay(let stay) = item { return total + stay.nights }
            return total
        }
    }

    var itemsNeedingReview: Int { items.filter(\.needsReview).count }

    /// The weakest link in the chain. A journey is only as well-evidenced as its worst item.
    var evidence: EvidenceLevel { items.map(\.evidence).min() ?? .selfReported }

    /// Great-circle distance across all segments. Road and rail distance is *not* the same
    /// thing as great-circle distance, so anything showing this must say which it is.
    var greatCircleKilometres: Double {
        items.reduce(into: 0.0) { total, item in
            guard case .segment(let seg) = item else { return }
            let a = CLLocation(latitude: seg.origin.latitude, longitude: seg.origin.longitude)
            let b = CLLocation(latitude: seg.destination.latitude, longitude: seg.destination.longitude)
            total += a.distance(from: b) / 1000
        }
    }
}
