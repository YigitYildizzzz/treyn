import Foundation

/// Airlines to choose from when a flight is added by hand.
///
/// Typed names drift — "THY", "Turkish", "Türk Hava Yolları" — and a carrier spelled four
/// ways is four carriers in the archive. A list keeps one spelling, and its code fills the
/// start of the flight number. Not every airline in the world: the ones people here fly,
/// and "Other" for the rest, where the name is typed as before.
nonisolated struct Airline: Identifiable, Hashable, Sendable {
    let name: String
    /// IATA designator: the two characters a flight number starts with.
    let code: String
    /// What people also call it, for search: "THY", "SWISS".
    var aliases: [String] = []

    var id: String { code }

    static func matching(_ query: String) -> [Airline] {
        let q = query.trimmingCharacters(in: .whitespaces).folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
        guard !q.isEmpty else { return all }
        return all.filter { airline in
            ([airline.name, airline.code] + airline.aliases).contains {
                $0.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil).contains(q)
            }
        }
    }

    static let all: [Airline] = [
        Airline(name: "Aegean Airlines", code: "A3"),
        Airline(name: "Aer Lingus", code: "EI"),
        Airline(name: "Aeroflot", code: "SU"),
        Airline(name: "Aeroméxico", code: "AM"),
        Airline(name: "Air Arabia", code: "G9"),
        Airline(name: "Air Astana", code: "KC"),
        Airline(name: "Air Canada", code: "AC"),
        Airline(name: "Air China", code: "CA"),
        Airline(name: "Air Europa", code: "UX"),
        Airline(name: "Air France", code: "AF"),
        Airline(name: "Air India", code: "AI"),
        Airline(name: "Air New Zealand", code: "NZ"),
        Airline(name: "Air Serbia", code: "JU"),
        Airline(name: "AJet", code: "VF", aliases: ["AnadoluJet"]),
        Airline(name: "Alaska Airlines", code: "AS"),
        Airline(name: "All Nippon Airways", code: "NH", aliases: ["ANA"]),
        Airline(name: "American Airlines", code: "AA"),
        Airline(name: "Asiana Airlines", code: "OZ"),
        Airline(name: "Austrian Airlines", code: "OS"),
        Airline(name: "Avianca", code: "AV"),
        Airline(name: "Azerbaijan Airlines", code: "J2", aliases: ["AZAL"]),
        Airline(name: "British Airways", code: "BA"),
        Airline(name: "Brussels Airlines", code: "SN"),
        Airline(name: "Cathay Pacific", code: "CX"),
        Airline(name: "China Airlines", code: "CI"),
        Airline(name: "China Eastern", code: "MU"),
        Airline(name: "China Southern", code: "CZ"),
        Airline(name: "Condor", code: "DE"),
        Airline(name: "Copa Airlines", code: "CM"),
        Airline(name: "Corendon Airlines", code: "XC"),
        Airline(name: "Croatia Airlines", code: "OU"),
        Airline(name: "Delta Air Lines", code: "DL"),
        Airline(name: "easyJet", code: "U2"),
        Airline(name: "EgyptAir", code: "MS"),
        Airline(name: "El Al", code: "LY"),
        Airline(name: "Emirates", code: "EK"),
        Airline(name: "Ethiopian Airlines", code: "ET"),
        Airline(name: "Etihad Airways", code: "EY"),
        Airline(name: "Eurowings", code: "EW"),
        Airline(name: "EVA Air", code: "BR"),
        Airline(name: "Finnair", code: "AY"),
        Airline(name: "flydubai", code: "FZ"),
        Airline(name: "flynas", code: "XY"),
        Airline(name: "Garuda Indonesia", code: "GA"),
        Airline(name: "Georgian Airways", code: "A9"),
        Airline(name: "Gulf Air", code: "GF"),
        Airline(name: "Iberia", code: "IB"),
        Airline(name: "Icelandair", code: "FI"),
        Airline(name: "IndiGo", code: "6E"),
        Airline(name: "ITA Airways", code: "AZ", aliases: ["Alitalia"]),
        Airline(name: "Japan Airlines", code: "JL", aliases: ["JAL"]),
        Airline(name: "Jazeera Airways", code: "J9"),
        Airline(name: "Jet2", code: "LS"),
        Airline(name: "JetBlue", code: "B6"),
        Airline(name: "Kenya Airways", code: "KQ"),
        Airline(name: "KLM", code: "KL"),
        Airline(name: "Korean Air", code: "KE"),
        Airline(name: "Kuwait Airways", code: "KU"),
        Airline(name: "LATAM Airlines", code: "LA"),
        Airline(name: "LOT Polish Airlines", code: "LO"),
        Airline(name: "Lufthansa", code: "LH"),
        Airline(name: "Malaysia Airlines", code: "MH"),
        Airline(name: "Middle East Airlines", code: "ME", aliases: ["MEA"]),
        Airline(name: "Norwegian", code: "DY"),
        Airline(name: "Oman Air", code: "WY"),
        Airline(name: "Pakistan International Airlines", code: "PK", aliases: ["PIA"]),
        Airline(name: "Pegasus Airlines", code: "PC"),
        Airline(name: "Philippine Airlines", code: "PR"),
        Airline(name: "Qantas", code: "QF"),
        Airline(name: "Qatar Airways", code: "QR"),
        Airline(name: "Royal Air Maroc", code: "AT"),
        Airline(name: "Royal Jordanian", code: "RJ"),
        Airline(name: "Ryanair", code: "FR"),
        Airline(name: "SAS Scandinavian Airlines", code: "SK", aliases: ["SAS"]),
        Airline(name: "Saudia", code: "SV"),
        Airline(name: "Singapore Airlines", code: "SQ"),
        Airline(name: "South African Airways", code: "SA"),
        Airline(name: "Southwest Airlines", code: "WN"),
        Airline(name: "SunExpress", code: "XQ"),
        Airline(name: "Swiss", code: "LX", aliases: ["SWISS International Air Lines"]),
        Airline(name: "TAP Air Portugal", code: "TP"),
        Airline(name: "Thai Airways", code: "TG"),
        Airline(name: "Transavia", code: "HV"),
        Airline(name: "Turkish Airlines", code: "TK", aliases: ["THY", "Türk Hava Yolları"]),
        Airline(name: "United Airlines", code: "UA"),
        Airline(name: "Uzbekistan Airways", code: "HY"),
        Airline(name: "Vietnam Airlines", code: "VN"),
        Airline(name: "Virgin Atlantic", code: "VS"),
        Airline(name: "Virgin Australia", code: "VA"),
        Airline(name: "Vueling", code: "VY"),
        Airline(name: "WestJet", code: "WS"),
        Airline(name: "Wizz Air", code: "W6"),
    ]
}
