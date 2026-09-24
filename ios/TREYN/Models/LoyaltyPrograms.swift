import Foundation

/// A frequent-flyer, hotel or card rewards programme that paid for part of a trip.
///
/// Chosen from a list rather than typed, because the yearly view adds miles up by
/// programme: "Miles&Smiles", "miles and smiles" and "THY" typed on three bookings are three
/// programmes to a sum and one to the person who typed them. The name stored is the
/// programme's own current name, so a list that grows later still recognises what was
/// saved before it.
///
/// Programme, unit and card are three different things, and only the first two live here.
/// American Express runs Membership Rewards, whose unit is the MR point, earned on a
/// Platinum card. The card is how the points were earned; the programme is what was spent.
/// Co-branded cards (a Delta Amex, a Marriott Chase card) are not programmes of their own —
/// their points belong to the airline or hotel programme already listed.
nonisolated struct LoyaltyProgram: Identifiable, Hashable, Sendable {
    enum Kind: CaseIterable, Sendable {
        case airline, hotel, bank

        var title: String {
            switch self {
            case .airline: "Airlines"
            case .hotel: "Hotels"
            case .bank: "Cards and banks"
            }
        }
    }

    /// Stored with the payment and shown to the person. Unique in the list.
    let name: String
    /// Who runs it: "Turkish Airlines", "American Express".
    let operatedBy: String
    /// What a balance is counted in: "miles", "Avios", "MR points".
    let unit: String
    let kind: Kind
    /// Searchable, never shown: airline codes, former names, member brands, the names
    /// people actually say ("THY", "Amex", "Executive Club").
    let aliases: [String]

    var id: String { name }

    init(_ name: String, _ operatedBy: String, _ unit: String, _ kind: Kind, _ aliases: [String] = []) {
        self.name = name
        self.operatedBy = operatedBy
        self.unit = unit
        self.kind = kind
        self.aliases = aliases
    }
}

// MARK: - Lookup

nonisolated extension LoyaltyProgram {
    /// The programme saved under this name, if it is one of ours.
    ///
    /// Recognises the names people typed before there was a list — "Miles and smiles",
    /// "THY", "Amex" — so an old payment joins its programme instead of staying a stray
    /// spelling that the yearly total counts separately.
    static func named(_ name: String?) -> LoyaltyProgram? {
        guard let name, !name.isEmpty else { return nil }
        return byKey[key(name)]
    }

    /// Case, accents, spaces and punctuation ignored: "Miles & Smiles", "MILES&SMILES" and
    /// "miles&smiles" are one programme.
    private static func key(_ text: String) -> String {
        text.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
            .lowercased()
            .filter { $0.isLetter || $0.isNumber }
    }

    private static let byKey: [String: LoyaltyProgram] = {
        var map: [String: LoyaltyProgram] = [:]
        // Names first, so an alias can never take a real programme's name.
        for program in all { map[key(program.name)] = program }
        for program in all {
            for alias in program.aliases {
                let aliasKey = key(alias)
                if aliasKey.count >= 2, map[aliasKey] == nil { map[aliasKey] = program }
            }
        }
        return map
    }()

    /// This kind's programmes that match what was typed, alphabetically.
    static func matching(_ query: String, kind: Kind) -> [LoyaltyProgram] {
        let query = query.trimmingCharacters(in: .whitespaces)
        return all
            .filter { $0.kind == kind && (query.isEmpty || $0.matches(query)) }
            .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    func matches(_ query: String) -> Bool {
        ([name, operatedBy, unit] + aliases).contains { $0.localizedStandardContains(query) }
    }

    /// The programmes this booking most likely earned or spent in, shown first.
    ///
    /// A TK flight suggests Miles&Smiles and a Hilton stay suggests Hilton Honors. Only a
    /// suggestion: an award seat on Turkish Airlines is as often bought with Aeroplan points,
    /// which is why the whole list stays one tap away.
    static func suggested(for item: JourneyItem) -> [LoyaltyProgram] {
        var found: [LoyaltyProgram] = []
        switch item {
        case .segment(let segment):
            guard segment.mode == .flight else { return [] }
            // The airline's two-character code, off the front of the flight number.
            if let code = segment.serviceCode?.uppercased().prefix(2), code.count == 2 {
                found += all.filter { $0.kind == .airline && $0.aliases.contains(String(code)) }
            }
            let carrier = segment.carrier.trimmingCharacters(in: .whitespaces)
            if carrier.count >= 3 {
                found += all.filter {
                    $0.kind == .airline && ($0.operatedBy.localizedCaseInsensitiveContains(carrier)
                        || $0.aliases.contains { $0.caseInsensitiveCompare(carrier) == .orderedSame })
                }
            }
        case .stay(let stay):
            // Whole words only, and nothing shorter than four letters: "ALL" and "JEN" are
            // real brands and also ordinary words inside a hotel's name.
            found += all.filter { program in
                program.kind == .hotel && program.aliases.contains { brand in
                    brand.count >= 4 && stay.property.range(
                        of: "\\b\(NSRegularExpression.escapedPattern(for: brand))\\b",
                        options: [.regularExpression, .caseInsensitive],
                    ) != nil
                }
            }
        }
        var seen = Set<String>()
        return found.filter { seen.insert($0.name).inserted }
    }

    /// "45,000 Avios": the count in the programme's own unit.
    ///
    /// A programme typed in by hand has no unit we know, so it gets none rather than a
    /// guess: "45,000" is true, "45,000 miles" might not be. With no programme at all it
    /// is miles, which is what the field has always meant.
    static func countLine(_ amount: Int, program: String?) -> String {
        let count = amount.formatted(.number.grouping(.automatic))
        guard let program, !program.isEmpty else { return "\(count) miles" }
        if let known = named(program) { return "\(count) \(known.unit)" }
        return count
    }

    /// "45,000 Avios · The British Airways Club".
    static func amountLine(_ amount: Int, program: String?) -> String {
        let count = countLine(amount, program: program)
        guard let program, !program.isEmpty else { return count }
        return "\(count) · \(named(program)?.name ?? program)"
    }
}

// MARK: - The list

nonisolated extension LoyaltyProgram {
    /// Programme names and units as each programme currently states them. Former names are
    /// aliases, so an old booking that still says "Executive Club" is found by search.
    static let all: [LoyaltyProgram] = airlines + hotels + banks

    private static let airlines: [LoyaltyProgram] = [
        .init("Miles & More", "Lufthansa Group and partners", "miles", .airline,
              ["Lufthansa", "LH", "SWISS", "LX", "Austrian", "OS", "Brussels Airlines", "SN", "LOT", "LO", "Miles and More"]),
        .init("Flying Blue", "Air France / KLM", "miles", .airline, ["Air France", "AF", "KLM", "KL"]),
        .init("The British Airways Club", "British Airways", "Avios", .airline,
              ["BA", "Executive Club", "British Airways Executive Club"]),
        .init("Iberia Club", "Iberia", "Avios", .airline, ["IB", "Iberia Plus"]),
        .init("AerClub", "Aer Lingus", "Avios", .airline, ["EI"]),
        .init("Vueling Club", "Vueling", "Avios", .airline, ["VY"]),
        .init("Finnair Plus", "Finnair", "Avios", .airline, ["AY"]),
        .init("Miles&Smiles", "Turkish Airlines", "miles", .airline,
              ["THY", "TK", "Türk Hava Yolları", "Turkish", "Miles and Smiles"]),
        .init("Miles+Bonus", "AEGEAN / Olympic Air", "miles", .airline, ["A3", "Aegean", "OA", "Olympic"]),
        .init("TAP Miles&Go", "TAP Air Portugal", "miles", .airline, ["TP", "TAP"]),
        .init("EuroBonus", "SAS", "points", .airline, ["SK", "Scandinavian"]),
        .init("Flying Club", "Virgin Atlantic", "Virgin Points", .airline, ["VS"]),
        .init("SUMA", "Air Europa", "miles", .airline, ["UX"]),
        .init("airBaltic Club", "airBaltic", "points", .airline, ["BT"]),
        .init("AAdvantage", "American Airlines", "miles", .airline, ["AA", "American"]),
        .init("MileagePlus", "United Airlines", "miles", .airline, ["UA", "United"]),
        .init("SkyMiles", "Delta Air Lines", "miles", .airline, ["DL", "Delta"]),
        .init("Atmos Rewards", "Alaska Airlines / Hawaiian Airlines", "points", .airline,
              ["AS", "Alaska", "HA", "Hawaiian", "Mileage Plan", "HawaiianMiles"]),
        .init("Aeroplan", "Air Canada", "points", .airline, ["AC"]),
        .init("Rapid Rewards", "Southwest Airlines", "points", .airline, ["WN", "Southwest"]),
        .init("TrueBlue", "JetBlue", "points", .airline, ["B6"]),
        .init("FRONTIER Miles", "Frontier Airlines", "miles", .airline, ["F9", "Frontier"]),
        .init("Aeromexico Rewards", "Aeromexico", "points", .airline, ["AM", "Club Premier"]),
        .init("LifeMiles", "Avianca", "miles", .airline, ["AV"]),
        .init("ConnectMiles", "Copa Airlines", "miles", .airline, ["CM", "Copa"]),
        // Miles in some countries and points in others; "miles" is the common case.
        .init("LATAM Pass", "LATAM Airlines", "miles", .airline, ["LA", "LATAM"]),
        .init("Smiles", "GOL", "miles", .airline, ["G3"]),
        .init("Aerolíneas Plus", "Aerolíneas Argentinas", "miles", .airline, ["AR"]),
        .init("Emirates Skywards", "Emirates / flydubai", "miles", .airline, ["EK", "FZ", "Skywards"]),
        .init("Etihad Guest", "Etihad Airways", "miles", .airline, ["EY"]),
        .init("Privilege Club", "Qatar Airways", "Avios", .airline, ["QR", "Qatar"]),
        .init("Sindbad", "Oman Air", "miles", .airline, ["WY"]),
        .init("AlFursan", "Saudia", "miles", .airline, ["SV", "Saudi"]),
        .init("Royal Club", "Royal Jordanian", "miles", .airline, ["RJ"]),
        .init("Cedar Miles", "Middle East Airlines", "miles", .airline, ["ME", "MEA"]),
        .init("Safar Flyer", "Royal Air Maroc", "miles", .airline, ["AT", "RAM"]),
        .init("ShebaMiles", "Ethiopian Airlines", "miles", .airline, ["ET"]),
        .init("Asante Rewards", "Kenya Airways", "miles", .airline, ["KQ"]),
        .init("Voyager", "South African Airways", "miles", .airline, ["SA", "SAA"]),
        .init("KrisFlyer", "Singapore Airlines / Scoot", "miles", .airline, ["SQ", "Scoot", "TR"]),
        .init("Cathay", "Cathay Pacific", "Asia Miles", .airline, ["CX"]),
        .init("ANA Mileage Club", "All Nippon Airways", "miles", .airline, ["NH", "ANA"]),
        .init("JAL Mileage Bank", "Japan Airlines", "miles", .airline, ["JL", "JAL"]),
        .init("SKYPASS", "Korean Air", "miles", .airline, ["KE"]),
        .init("Infinity MileageLands", "EVA Air", "miles", .airline, ["BR"]),
        .init("Dynasty Flyer", "China Airlines", "miles", .airline, ["CI"]),
        .init("PhoenixMiles", "Air China and partners", "kilometres", .airline, ["CA"]),
        .init("Eastern Miles", "China Eastern Airlines", "points", .airline, ["MU"]),
        .init("Sky Pearl Club", "China Southern Airlines", "kilometres", .airline, ["CZ"]),
        .init("Fortune Wings Club", "Hainan Airlines and partners", "points", .airline, ["HU"]),
        .init("Egret Miles", "XiamenAir", "kilometres", .airline, ["MF"]),
        .init("Royal Orchid Plus", "Thai Airways", "miles", .airline, ["TG"]),
        .init("Enrich", "Malaysia Airlines", "points", .airline, ["MH"]),
        .init("GarudaMiles", "Garuda Indonesia", "miles", .airline, ["GA"]),
        .init("Lotusmiles", "Vietnam Airlines", "miles", .airline, ["VN"]),
        .init("Maharaja Club", "Air India", "Maharaja Points", .airline,
              ["AI", "Flying Returns", "Club Vistara", "Vistara"]),
        .init("FlySmiLes", "SriLankan Airlines", "miles", .airline, ["UL"]),
        .init("Qantas Frequent Flyer", "Qantas", "Qantas Points", .airline, ["QF"]),
        .init("Velocity Frequent Flyer", "Virgin Australia", "Velocity Points", .airline, ["VA"]),
        .init("Airpoints", "Air New Zealand", "Airpoints Dollars", .airline, ["NZ"]),
    ]

    /// Aliases here are member brands, which is what a hotel booking actually names.
    private static let hotels: [LoyaltyProgram] = [
        .init("Marriott Bonvoy", "Marriott International", "points", .hotel,
              ["Marriott", "Sheraton", "Westin", "Ritz-Carlton", "St. Regis"]),
        .init("Hilton Honors", "Hilton", "points", .hotel,
              ["Hilton", "Conrad", "Waldorf Astoria", "DoubleTree", "Hampton"]),
        .init("World of Hyatt", "Hyatt", "points", .hotel,
              ["Hyatt", "Park Hyatt", "Grand Hyatt", "Andaz", "Hyatt Regency"]),
        .init("IHG One Rewards", "IHG Hotels & Resorts", "points", .hotel,
              ["IHG", "InterContinental", "Kimpton", "Crowne Plaza", "Holiday Inn"]),
        .init("ALL – Accor", "Accor", "points", .hotel,
              ["ALL", "Accor", "Sofitel", "Fairmont", "Pullman", "Novotel", "ibis"]),
        .init("Wyndham Rewards", "Wyndham Hotels & Resorts", "points", .hotel,
              ["Wyndham", "Ramada", "Days Inn", "Super 8"]),
        // "Quality Inn", not "Quality": in the Nordics, "Quality Hotel" is another chain.
        .init("Choice Privileges", "Choice Hotels", "points", .hotel,
              ["Comfort Inn", "Comfort Suites", "Quality Inn", "Clarion", "Cambria"]),
        .init("Best Western Rewards", "Best Western", "points", .hotel, ["BWH", "Best Western"]),
        .init("Radisson Rewards", "Radisson Hotel Group", "points", .hotel, ["Radisson"]),
        .init("GHA DISCOVERY", "Global Hotel Alliance", "DISCOVERY Dollars", .hotel,
              ["GHA", "Anantara", "Kempinski", "Pan Pacific", "D$"]),
        .init("Shangri-La Circle", "Shangri-La Group", "points", .hotel, ["Shangri-La", "Kerry Hotel", "JEN"]),
        .init("MeliáRewards", "Meliá Hotels International", "points", .hotel,
              ["Melia", "Meliá", "Gran Meliá", "ME by Meliá"]),
        .init("I Prefer Hotel Rewards", "Preferred Hotels & Resorts", "points", .hotel, ["Preferred Hotels"]),
        .init("Leaders Club", "The Leading Hotels of the World", "points", .hotel, ["Leading Hotels", "LHW"]),
        .init("MyMillennium", "Millennium Hotels and Resorts", "MyPoints", .hotel, ["Millennium", "Copthorne"]),
    ]

    /// Where the same bank runs different programmes by country, the market is part of the
    /// name: the rules, and the partners points can move to, differ between them.
    private static let banks: [LoyaltyProgram] = [
        .init("Membership Rewards", "American Express", "MR points", .bank,
              ["Amex", "MR", "Amex Platinum", "Amex Gold", "Amex Green"]),
        .init("Ultimate Rewards", "Chase", "UR points", .bank, ["UR", "Sapphire", "Ink Business", "Freedom"]),
        .init("ThankYou Rewards", "Citi", "ThankYou Points", .bank, ["Strata"]),
        .init("Capital One Miles", "Capital One", "miles", .bank, ["Venture", "Venture X", "VentureOne"]),
        .init("Wells Fargo Rewards", "Wells Fargo", "points", .bank, ["Autograph"]),
        .init("Bilt Rewards", "Bilt", "Bilt Points", .bank),
        .init("Avion Rewards", "RBC Royal Bank", "Avion points", .bank, ["RBC", "ION"]),
        .init("TD Rewards", "TD Canada Trust", "TD Rewards Points", .bank, ["TD"]),
        .init("Aventura", "CIBC", "Aventura Points", .bank),
        .init("HSBC Rewards (UK)", "HSBC UK", "points", .bank, ["Premier World Elite"]),
        .init("RevPoints", "Revolut", "RevPoints", .bank),
        .init("DBS Rewards", "DBS", "DBS Points", .bank, ["DBS Altitude", "Vantage"]),
        .init("UOB Rewards", "UOB", "UNI$", .bank, ["PRVI Miles"]),
        .init("OCBC Rewards", "OCBC", "OCBC$", .bank),
        .init("OCBC 90°N", "OCBC", "90°N Miles", .bank, ["90N"]),
        .init("OCBC VOYAGE", "OCBC", "VOYAGE Miles", .bank),
        .init("EDGE REWARDS", "Axis Bank", "EDGE REWARD Points", .bank, ["Magnus"]),
        .init("EDGE Miles", "Axis Bank", "EDGE Miles", .bank, ["Axis ATLAS"]),
        .init("HDFC Reward Points", "HDFC Bank", "Reward Points", .bank, ["Infinia", "Diners Club Black", "SmartBuy"]),
        .init("ANZ Rewards", "ANZ", "ANZ Reward Points", .bank),
        .init("Altitude Rewards", "Westpac", "Altitude Points", .bank),
        .init("Plus Points", "Emirates NBD", "Plus Points", .bank, ["ENBD"]),
        .init("Esfera", "Santander Brasil", "Esfera points", .bank),
        .init("Livelo", "Livelo", "Livelo points", .bank, ["Bradesco"]),
    ]
}
