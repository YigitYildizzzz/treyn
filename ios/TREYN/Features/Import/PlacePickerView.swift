import SwiftUI

/// A place for a record typed in by hand: a known city or airport, or a name as written.
nonisolated struct PickedPlace: Equatable, Sendable {
    let city: String
    /// Set when the place came from a suggestion. What puts the leg on the map.
    let code: String?
    /// A station or port picked from the suggestions.
    var station: String? = nil

    var dto: PlaceInputDTO { PlaceInputDTO(city: city, code: code, station: station) }
}

/// Choosing where a leg starts or ends.
///
/// Suggestions come first because a known place is what draws the leg on the atlas and
/// what lets a booking forwarded later find this record. A town the list does not know can
/// still be used as typed — it is stored honestly, just not placed on the map.
struct PlacePickerView: View {
    let title: String
    /// Airports for a flight; cities for a train, a bus, a ferry or a stay.
    let airports: Bool
    /// A train, bus or ferry: its stations and ports are offered with the cities.
    var stationsFor: TransportMode? = nil
    @Binding var selection: PickedPlace?

    @Environment(\.dismiss) private var dismiss
    @Environment(AppSession.self) private var appSession
    @State private var query = ""
    @State private var results: [PlaceSuggestionDTO] = []
    @State private var failed = false

    private var typed: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        List {
            if typed.isEmpty {
                // An empty list under a search field reads as broken. Say what to type.
                Section {
                    Text(airports ? "Type a city, or an airport code like EDI." : stationHint)
                        .font(Type.callout)
                        .foregroundStyle(Palette.inkSecondary)
                }
            }

            if !results.isEmpty {
                Section {
                    ForEach(results) { place in
                        Button {
                            choose(PickedPlace(city: place.city, code: place.airportCode, station: place.station))
                        } label: {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(place.station ?? place.city)
                                    .font(Type.body)
                                    .foregroundStyle(Palette.ink)
                                Text(airports ? "\(place.code) · \(place.country)"
                                     : place.station != nil ? "\(place.city), \(place.country)" : place.country)
                                    .font(Type.caption)
                                    .foregroundStyle(Palette.inkSecondary)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .contentShape(Rectangle())
                        }
                    }
                }
            }

            if !typed.isEmpty {
                Section {
                    Button {
                        choose(PickedPlace(city: typed, code: nil))
                    } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Use “\(typed)”")
                                .font(Type.body)
                                .foregroundStyle(Palette.ink)
                            Text("Kept as written. A place we don't know isn't drawn on your map.")
                                .font(Type.caption)
                                .foregroundStyle(Palette.inkSecondary)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(Rectangle())
                    }
                } footer: {
                    if failed {
                        Text("Suggestions are unavailable right now. You can still use the name as typed.")
                    }
                }
            }
        }
        .searchable(
            text: $query,
            placement: .navigationBarDrawer(displayMode: .always),
            prompt: airports ? "City or airport code" : stationPrompt,
        )
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .task(id: typed) { await search() }
    }

    private func search() async {
        guard !typed.isEmpty else {
            results = []
            return
        }
        // Wait for a pause in typing: a request per keystroke answers questions nobody is
        // asking any more by the time they come back.
        try? await Task.sleep(for: .milliseconds(250))
        guard !Task.isCancelled else { return }
        do throws(APIError) {
            results = try await appSession.client.searchPlaces(typed, airports: airports, stationsFor: stationsFor)
            failed = false
        } catch {
            appSession.handleExpiry(error)
            results = []
            failed = true
        }
    }

    private var stationHint: LocalizedStringKey {
        switch stationsFor {
        case .train: "Type a city, or a station like Shin-Osaka."
        case .bus: "Type a city or a bus station."
        case .ferry: "Type a city or a port."
        default: "Type a city or town."
        }
    }

    private var stationPrompt: LocalizedStringKey {
        switch stationsFor {
        case .train: "City or station"
        case .bus: "City or bus station"
        case .ferry: "City or port"
        default: "City"
        }
    }

    private func choose(_ place: PickedPlace) {
        selection = place
        dismiss()
    }
}
