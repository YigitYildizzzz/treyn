import Foundation

/// A correction to a filed record.
///
/// Every field is optional and only the changed ones are sent. Encoding the whole record
/// back would let a screen holding stale data overwrite a correction made elsewhere, and
/// it would make every save read as an edit of everything — which matters here, because
/// editing a load-bearing field is what costs a record its provenance.
nonisolated struct SegmentEditBody: Encodable, Sendable {
    var mode: String?
    var originCity: String?
    var originCode: String?
    var destinationCity: String?
    var destinationCode: String?
    /// Local wall time as the ticket prints it: `2026-09-27T07:15`, never an instant.
    var departureLocal: String?
    var arrivalLocal: String?
    var carrier: String?
    var serviceCode: String?
    var cabinClass: String?
    var fareBrand: String?
    var aircraftRegistration: String?
    var seat: String?
    var coach: String?
    var seatPosition: String?

    var isEmpty: Bool {
        mode == nil && originCity == nil && originCode == nil
            && destinationCity == nil && destinationCode == nil
            && departureLocal == nil && arrivalLocal == nil
            && carrier == nil && serviceCode == nil
            && cabinClass == nil && fareBrand == nil && aircraftRegistration == nil
            && seat == nil && coach == nil && seatPosition == nil
    }
}

nonisolated struct StayEditBody: Encodable, Sendable {
    var property: String?
    var city: String?
    var code: String?
    var checkIn: String?
    var checkOut: String?
    var roomType: String?

    var isEmpty: Bool {
        property == nil && city == nil && code == nil
            && checkIn == nil && checkOut == nil && roomType == nil
    }
}

nonisolated struct RecordEditResponse: Decodable, Sendable {
    let ok: Bool
    /// Which fields the server considered actually different. Empty means nothing moved.
    let changed: [String]
}

nonisolated struct RecordDeleteResponse: Decodable, Sendable {
    let ok: Bool
    /// True when that was the last record and the trip went with it.
    let journeyEmptied: Bool
}

/// What the server refused, in words a traveller can act on.
///
/// Mapped here rather than in the view so every screen that edits a record refuses in the
/// same language, and so a new error code is one edit away from being explained.
nonisolated enum RecordEditError {
    static func message(forCode code: String) -> String {
        switch code {
        case "arrives_before_departure":
            "That would arrive before it departs. Check the dates as well as the times."
        case "checks_out_before_checking_in":
            "Check-out is before check-in."
        case "unrecognisable_origin", "unrecognisable_destination", "unrecognisable_place":
            "We could not place that. Try the airport code, or the city on its own."
        case "invalid_time":
            "That is not a time we can read."
        case "not_found":
            "This record is no longer in your archive."
        default:
            "That change did not go through."
        }
    }
}

/// The leg already in the archive that a new or moved one would sit on top of.
///
/// Nobody is on two journeys at once, so the server refuses the second and names the
/// first; the screen says which one, because only the person knows which of the two
/// really happened.
nonisolated struct OverlapDTO: Decodable, Sendable, Equatable {
    let mode: String
    let serviceCode: String?
    let originCity: String
    let destinationCity: String
    /// The times on the ticket, local to each end: "2026-10-07T16:19".
    let departureLocal: String
    let arrivalLocal: String

    /// "TK1979, Istanbul to London, 7 Oct, 16:19–20:19"
    var summary: String {
        let parse = Date.ISO8601FormatStyle(timeZone: .gmt).year().month().day().time(includingFractionalSeconds: false)
        let route = String(localized: "\(originCity) to \(destinationCity)")
        let name = serviceCode.map { "\($0), \(route)" } ?? route
        // Read and printed in the same fixed zone, so the wall times come back as typed.
        guard let departure = try? parse.parse(departureLocal + ":00"),
              let arrival = try? parse.parse(arrivalLocal + ":00")
        else { return name }
        let day = Fmt.dayMonth(departure, in: "GMT")
        return "\(name), \(day), \(Fmt.time(departure, in: "GMT"))–\(Fmt.time(arrival, in: "GMT"))"
    }

    /// What the form says when it refuses.
    var message: String {
        String(localized: "This overlaps \(summary). Nobody is on two journeys at once: if one of them changed, edit or delete that one first.")
    }
}

/// How an edit to a leg came out: saved, or refused because it would sit on another leg.
nonisolated enum SegmentEditOutcome: Sendable, Equatable {
    case saved
    case overlaps(OverlapDTO)
}
