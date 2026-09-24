import SwiftUI

/// Which programme's miles or points paid for this.
///
/// Searchable, because ninety-nine programmes is a list nobody scrolls to the end of, and
/// search reaches the names people actually say — "THY", "Amex", "Executive Club" — not
/// only the official ones. The booking's own airline or hotel group comes first. Anything
/// not listed is "Other programme", where the name can be typed.
struct LoyaltyProgramPicker: View {
    /// The chosen programme's name, or empty for none.
    @Binding var selection: String
    /// True when the person chose to type a programme that is not listed.
    @Binding var isOther: Bool
    let suggested: [LoyaltyProgram]

    @Environment(\.dismiss) private var dismiss
    @State private var query = ""

    private var results: [(kind: LoyaltyProgram.Kind, programs: [LoyaltyProgram])] {
        LoyaltyProgram.Kind.allCases.compactMap { kind in
            let programs = LoyaltyProgram.matching(query, kind: kind)
            return programs.isEmpty ? nil : (kind, programs)
        }
    }

    var body: some View {
        List {
            if query.isEmpty, !suggested.isEmpty {
                Section("For this booking") {
                    ForEach(suggested) { row($0) }
                }
            }

            ForEach(results, id: \.kind) { group in
                Section(group.kind.title) {
                    ForEach(group.programs) { row($0) }
                }
            }

            Section {
                Button {
                    choose(nil, other: true)
                } label: {
                    rowLabel(title: "Other programme", detail: "Type its name", selected: isOther)
                }
                if !selection.isEmpty || isOther {
                    Button {
                        choose(nil, other: false)
                    } label: {
                        rowLabel(title: "No programme", detail: nil, selected: false)
                    }
                }
            } footer: {
                if results.isEmpty {
                    Text("Nothing called “\(query)” in the list. Choose Other programme and type its name.")
                }
            }
        }
        .searchable(
            text: $query,
            placement: .navigationBarDrawer(displayMode: .always),
            prompt: "Airline, hotel or card",
        )
        .navigationTitle("Programme")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func row(_ program: LoyaltyProgram) -> some View {
        Button {
            choose(program, other: false)
        } label: {
            rowLabel(
                title: program.name,
                detail: "\(program.operatedBy) · \(program.unit)",
                selected: !isOther && selection == program.name,
            )
        }
    }

    private func rowLabel(title: String, detail: String?, selected: Bool) -> some View {
        HStack(spacing: Space.m) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(Type.body)
                    .foregroundStyle(Palette.ink)
                if let detail {
                    Text(detail)
                        .font(Type.caption)
                        .foregroundStyle(Palette.inkSecondary)
                }
            }
            Spacer(minLength: Space.s)
            if selected {
                Image(systemName: "checkmark")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(Palette.navy)
            }
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private func choose(_ program: LoyaltyProgram?, other: Bool) {
        isOther = other
        selection = program?.name ?? ""
        dismiss()
    }
}
