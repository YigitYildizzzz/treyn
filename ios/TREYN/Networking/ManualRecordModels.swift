import Foundation

// MARK: - Typed in by hand

/// A place as the person picked or typed it. A suggestion carries its code; a town typed
/// freely does not, and is stored as written.
nonisolated struct PlaceInputDTO: Encodable, Sendable, Equatable {
    let city: String
    let code: String?
    /// A station or port chosen from the suggestions.
    var station: String? = nil
}

nonisolated struct ManualLegBody: Encodable, Sendable {
    let kind = "segment"
    let mode: String
    let origin: PlaceInputDTO
    let destination: PlaceInputDTO
    /// Wall times where each end is, as on a ticket: "2026-11-02T07:15".
    let departureLocal: String
    let arrivalLocal: String
    let timesApproximate: Bool
    let carrier: String?
    let serviceCode: String?
    let cabinClass: String?
    let seat: String?
    let coach: String?
    let seatPosition: String?
}

nonisolated struct ManualStayBody: Encodable, Sendable {
    let kind = "stay"
    let property: String
    let place: PlaceInputDTO
    let checkIn: String
    let checkOut: String
    let roomType: String?
}

nonisolated enum ManualRecordBody: Encodable, Sendable {
    case leg(ManualLegBody)
    case stay(ManualStayBody)

    func encode(to encoder: any Encoder) throws {
        switch self {
        case .leg(let body): try body.encode(to: encoder)
        case .stay(let body): try body.encode(to: encoder)
        }
    }
}

nonisolated struct AddRecordResponse: Decodable, Sendable {
    let outcome: String
    let journeyId: String?
}

/// What adding a record by hand came to.
nonisolated enum AddRecordOutcome: Sendable, Equatable {
    case created(journeyId: String?)
    /// The archive already holds this leg or stay — usually from a forwarded booking.
    case alreadyInArchive(journeyId: String?)
    /// The server refused it for a reason the form can name: `arrives_before_departure`,
    /// `checks_out_before_checking_in`, `implausible_date`, `unusable_record`.
    case refused(String)
    /// It would sit on top of a leg already in the archive, which is named.
    case overlaps(OverlapDTO)
}

// MARK: - Place suggestions

nonisolated struct PlaceSuggestionDTO: Decodable, Sendable, Hashable, Identifiable {
    let city: String
    /// Empty for a town with no airport: Göreme, Kaş, Zermatt.
    let code: String
    let country: String
    /// A station or port in the city: "Shin-Osaka". Only when asked for by mode.
    let station: String?

    var id: String { "\(code)|\(city)|\(country)|\(station ?? "")" }
    var airportCode: String? { code.isEmpty ? nil : code }
}

nonisolated struct PlaceSuggestionList: Decodable, Sendable {
    let items: [PlaceSuggestionDTO]
}
