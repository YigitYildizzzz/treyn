import Foundation

/// A flight filled in from its number and day. See `flight-lookup.ts` on the server.
nonisolated struct FlightLookupDTO: Decodable, Sendable {
    /// Whose word it is: "yours", "bookings" or "aerodatabox".
    let source: String
    let number: String
    let carrier: String?
    let origin: FoundPlaceDTO
    let destination: FoundPlaceDTO
    /// Wall times where each end is: "2026-11-02T07:15".
    let departureLocal: String
    let arrivalLocal: String
    let aircraft: FoundAircraftDTO?

    /// Where the answer came from, said once under the form.
    var sourceLine: String {
        switch source {
        case "yours": String(localized: "Filled in from your own flights on \(number).")
        case "bookings": String(localized: "Filled in from bookings other travellers forwarded. Check the times against your ticket.")
        default: String(localized: "Filled in from AeroDataBox's schedule. Check the times against your ticket.")
        }
    }
}

nonisolated struct FoundPlaceDTO: Decodable, Sendable {
    let city: String
    let code: String?
    let country: String?
}

nonisolated struct FoundAircraftDTO: Decodable, Sendable {
    let registration: String?
    let model: String?
}

/// An aircraft by its registration: what it is, and where it has flown.
nonisolated struct AircraftDTO: Decodable, Sendable {
    let registration: String
    let details: AircraftDetailsDTO?
    let yours: [AircraftFlightDTO]
    let recent: [AircraftRecentDTO]
    let limited: Bool
}

nonisolated struct AircraftDetailsDTO: Decodable, Sendable {
    let model: String?
    let typeName: String?
    let airline: String?
    let ageYears: Double?
    let firstFlight: String?
    let seats: Int?
}

nonisolated struct AircraftFlightDTO: Decodable, Sendable, Identifiable {
    let id: String
    let journeyId: String
    let day: String
    let number: String?
    let from: String
    let to: String
}

nonisolated struct AircraftRecentDTO: Decodable, Sendable, Identifiable {
    let day: String
    let number: String
    let from: String?
    let to: String?

    var id: String { "\(day)|\(number)|\(from ?? "")" }
}
