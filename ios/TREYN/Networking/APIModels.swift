import Foundation

/// Wire shapes.
///
/// These are deliberately separate from the types in `TravelModel.swift`. What the server
/// sends and what the screens draw are two different things with two different reasons to
/// change, and collapsing them means every column rename reaches into a view. The mapping
/// between them is explicit and lives at the bottom of this file.
///
/// Field names are snake_case on the wire and converted by the decoder, so nothing here
/// carries a CodingKeys block just to restate the obvious.

nonisolated struct JourneySummaryDTO: Decodable, Sendable {
    let id: String
    let title: String
    let note: String?
    let isShared: Bool
    /// Null for a journey with no dated records yet, which is a real state, not an error.
    let startsAt: Date?
    let endsAt: Date?
    let itemCount: Int
    /// The list carries its journeys' records, so the cards and the atlas can be drawn
    /// from one request instead of one per journey.
    let items: [TimelineItemDTO]
    let evidence: String
    /// What the whole trip cost, in the person's own currency. Null when nothing on it has
    /// a price — which is most trips, and is not an error.
    let total: TripSpendDTO?
    /// How the trip was, by the person: 1 to 5 each, any of them absent. Optional so an
    /// older server's answer still decodes.
    let ratingTrip: Int?
    let ratingStay: Int?
    let ratingTravel: Int?
    let reviewedAt: Date?
}

nonisolated struct JourneyListDTO: Decodable, Sendable {
    let items: [JourneySummaryDTO]
}

/// Codable, not just Decodable: it rides along inside `Segment` and `Stay`, which the app
/// encodes when it caches an archive locally.
nonisolated struct AmendmentDTO: Codable, Sendable, Hashable {
    let field: String
    let previousValue: String?
    let newValue: String?
    let changedAt: Date

    /// "Arrives" rather than "arrival_local". The server names fields for storage; a
    /// person reading their own archive is owed the name they saw on the screen.
    var readableField: String {
        switch field {
        case "origin_city", "origin_code": "Departure place"
        case "destination_city", "destination_code": "Destination"
        case "departure_local": "Departure time"
        case "arrival_local": "Arrival time"
        case "carrier": "Carrier"
        case "service_code": "Number"
        case "mode": "Mode"
        case "property": "Property"
        case "city", "code": "Place"
        case "check_in": "Check in"
        case "check_out": "Check out"
        default: field.replacingOccurrences(of: "_", with: " ").capitalized
        }
    }
}

nonisolated struct TimelineItemDTO: Decodable, Sendable {
    let id: String
    /// "segment" or "stay". The kind decides which of the fields below are populated.
    let kind: String
    let mode: String
    let evidence: String

    let startsAt: Date
    let endsAt: Date

    let originCity: String?
    let originCode: String?
    let originLat: Double?
    let originLon: Double?
    /// Optional: older servers never sent it, and every country count read "1".
    let originCountry: String?

    let destinationCity: String?
    let destinationCode: String?
    let destinationLat: Double?
    let destinationLon: Double?
    let destinationCountry: String?

    let carrier: String?
    let serviceCode: String?
    let property: String?
    /// The departure or arrival time is a guess nobody gave — a filled gap's window, or
    /// "I don't remember the times". Optional so an older server's answer still decodes.
    let timesGuessed: Bool?
    /// Where the person sat. Optional so an older server's answer still decodes.
    let seat: String?
    let coach: String?
    let seatPosition: String?
    /// The station or port at each end; absent from servers before stations.
    let originStation: String?
    let destinationStation: String?
    /// How the record came in; absent from servers before it was sent.
    let source: String?

    /// How you travelled, normalised: "business", "economy", "sleeper".
    let cabinClass: String?
    /// The operator's own wording: "EcoFly", "Business Flex".
    let fareBrand: String?
    /// The aircraft itself — TC-LTA. Not the flight number.
    let aircraftRegistration: String?
    /// "Premium King Suite".
    let roomType: String?

    /// What this record used to say, oldest first.
    ///
    /// Sent with the record rather than fetched on demand, because a correction has to be
    /// visible the moment the record is drawn. A change nobody is shown is not an audit
    /// trail; it is a deleted fact with extra steps.
    let amendments: [AmendmentDTO]?

    /// What this record cost, already converted. Null for most records: a price is
    /// something the traveller adds, never something we assume.
    let payment: PaymentDTO?

    /// Where each end of this leg happens, as an IANA zone.
    ///
    /// Optional because a record filed before the server sent them has none. The times are
    /// still correct instants; they just have to be rendered somewhere, and the device's
    /// own zone is the fallback.
    let departureTimezone: String?
    let arrivalTimezone: String?
}

nonisolated struct JourneyDetailDTO: Decodable, Sendable {
    let id: String
    let title: String
    let note: String?
    let isShared: Bool
    let createdAt: Date
    let items: [TimelineItemDTO]
    /// The journey's floor: a journey is only as well-evidenced as its weakest record.
    let evidence: String
}

nonisolated struct SignInResponse: Decodable, Sendable {
    let token: String
    let user: SignedInUserDTO
}

nonisolated struct SignedInUserDTO: Decodable, Sendable {
    let id: String
    let email: String
    let displayName: String?
    let importAddress: String
    let termsAccepted: Bool?
}

// MARK: - Decoding

nonisolated enum APIDecoding {
    /// The server serialises timestamps with `JSON.stringify`, which emits milliseconds:
    /// `2026-10-18T06:15:00.000Z`. Foundation's `.iso8601` strategy rejects fractional
    /// seconds, so using it would fail on every single row. Both spellings are accepted
    /// here because one day a field will arrive without the milliseconds and that should
    /// not be an outage.
    static let decoder: JSONDecoder = {
        let withFraction = ISO8601DateFormatter()
        withFraction.formatOptions = [.withInternetDateTime, .withFractionalSeconds]

        let plain = ISO8601DateFormatter()
        plain.formatOptions = [.withInternetDateTime]

        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        decoder.dateDecodingStrategy = .custom { decoder in
            let text = try decoder.singleValueContainer().decode(String.self)
            if let date = withFraction.date(from: text) ?? plain.date(from: text) {
                return date
            }
            throw DecodingError.dataCorrupted(
                .init(codingPath: decoder.codingPath,
                      debugDescription: "Not an ISO 8601 timestamp: \(text)")
            )
        }
        return decoder
    }()
}

// MARK: - Mapping to the app's own types

nonisolated extension EvidenceLevel {
    /// The server names evidence; the app ranks it. Anything unrecognised is treated as the
    /// weakest level rather than dropped, because a record we cannot rank is still a record
    /// the traveller entered, and silently losing it is worse than showing it as unverified.
    init(wire: String) {
        switch wire {
        case "provider_confirmed": self = .providerConfirmed
        case "document_supported": self = .documentSupported
        default: self = .selfReported
        }
    }
}

nonisolated extension TimelineItemDTO {
    var isStay: Bool { kind == "stay" }

    var transportMode: TransportMode { TransportMode(rawValue: mode) ?? .flight }

    /// Every record used to say "From a document", the ones typed in by hand included.
    var importSource: ImportSource {
        switch source {
        case "manual": .manual
        case "forwarded_email": .forwardedEmail
        case "connected_account": .connectedAccount
        default: .document
        }
    }

    /// A place the app can draw, or nil when the server had no coordinates for it.
    func place(
        city: String?, code: String?, country: String?, lat: Double?, lon: Double?, station: String? = nil,
    ) -> Place? {
        guard let city else { return nil }
        guard let lat, let lon else {
            // Named but unlocated. Kept, because the person confirmed this record and it
            // belongs in their timeline; the map filters on `isLocated` instead.
            return Place(city: city, code: code, country: country ?? "",
                         latitude: 0, longitude: 0, station: station, isLocated: false)
        }
        return Place(city: city, code: code, country: country ?? "", latitude: lat, longitude: lon,
                     station: station)
    }

    var origin: Place? {
        place(city: originCity, code: originCode, country: originCountry, lat: originLat, lon: originLon,
              station: originStation)
    }
    var destination: Place? {
        place(city: destinationCity, code: destinationCode, country: destinationCountry,
              lat: destinationLat, lon: destinationLon, station: destinationStation)
    }
}

// MARK: - Wire to archive

nonisolated extension TimelineItemDTO {
    /// A record the app can draw, or nil when the server sent one it cannot place.
    ///
    /// Nil only when the record has no place names at all. A place with a name but no
    /// coordinates is kept and marked unlocated, so the timeline shows it and the map
    /// leaves it out; the alternative deletes something the person confirmed.
    func toJourneyItem() -> JourneyItem? {
        let level = EvidenceLevel(wire: evidence)
        guard let uuid = UUID(uuidString: id) else { return nil }

        if isStay {
            guard let place = origin else { return nil }
            return .stay(Stay(
                id: uuid,
                property: property ?? place.city,
                place: place,
                checkIn: startsAt,
                checkOut: endsAt,
                timezone: arrivalTimezone,
                amendments: amendments ?? [],
                payment: payment,
                roomType: roomType,
                evidence: level,
                source: importSource,
            ))
        }

        guard let from = origin, let to = destination else { return nil }
        return .segment(Segment(
            id: uuid,
            mode: transportMode,
            origin: from,
            destination: to,
            scheduledDeparture: startsAt,
            scheduledArrival: endsAt,
            departureTimezone: departureTimezone,
            arrivalTimezone: arrivalTimezone,
            amendments: amendments ?? [],
            payment: payment,
            cabinClass: cabinClass,
            fareBrand: fareBrand,
            aircraftRegistration: aircraftRegistration,
            carrier: carrier ?? "",
            serviceCode: serviceCode,
            evidence: level,
            source: importSource,
            timesGuessed: timesGuessed,
            seat: seat,
            coach: coach,
            seatPosition: seatPosition,
        ))
    }
}

nonisolated extension JourneySummaryDTO {
    func toJourney() -> Journey? {
        guard let uuid = UUID(uuidString: id) else { return nil }
        return Journey(
            id: uuid,
            title: title,
            items: items.compactMap { $0.toJourneyItem() },
            isShared: isShared,
            note: note,
            total: total,
            review: reviewedAt.map {
                TripReview(trip: ratingTrip, stay: ratingStay, travel: ratingTravel, reviewedAt: $0)
            },
        )
    }
}

/// A trip's review as sent: the whole of it each time, every field present, absent ones as
/// null. All empty takes the review back.
nonisolated struct TripReviewBody: Encodable, Sendable {
    let trip: Int?
    let stay: Int?
    let travel: Int?
    let note: String?

    private enum CodingKeys: String, CodingKey { case trip, stay, travel, note }

    // Written out because the synthesised version leaves nil out, and the server reads a
    // missing rating as a malformed request rather than as "not rated".
    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(trip, forKey: .trip)
        try container.encode(stay, forKey: .stay)
        try container.encode(travel, forKey: .travel)
        try container.encode(note, forKey: .note)
    }
}

nonisolated struct TripReviewDTO: Decodable, Sendable {
    let ratingTrip: Int?
    let ratingStay: Int?
    let ratingTravel: Int?
    let note: String?
    let reviewedAt: Date?
}
