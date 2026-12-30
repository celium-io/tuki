import SwiftUI

private let lime = Color(red: 0.64, green: 0.96, blue: 0.26)
private let orange = Color(red: 1, green: 0.53, blue: 0.33)
private let pink = Color(red: 1, green: 0.26, blue: 0.45)

private enum Screen: Hashable {
    case conversation(String), projects, message
}

@main
struct TukiWatch: App {
    @Environment(\.scenePhase) private var phase
    @StateObject private var link = WatchLink()

    private var path: [Screen] {
        let state = link.state
        let base: [Screen] = state.creating ? [.projects] : state.open.map { [.conversation($0)] } ?? []
        return base + (state.draft != nil || state.pending?.action == .create ? [.message] : [])
    }

    var body: some Scene {
        WindowGroup {
            NavigationStack(path: Binding(get: { path }, set: { next in
                if next.count < path.count { link.update { $0.back() } }
            })) {
                Threads(link: link).navigationDestination(for: Screen.self) { screen in
                    switch screen {
                    case .conversation: Conversation(link: link)
                    case .projects: Projects(link: link)
                    case .message: Message(link: link)
                    }
                }
            }
            .tint(lime)
            .privacySensitive()
            .opacity(phase == .active ? 1 : 0)
            .onChange(of: phase, initial: true) { _, phase in link.setForeground(phase == .active) }
        }
    }
}

private struct Notes: View {
    let state: WatchState

    var body: some View {
        if let notice = state.notice { Text(notice).font(.footnote).foregroundStyle(orange) }
        if let trouble = state.trouble {
            Text(WatchState.explain(trouble)).font(.footnote).foregroundStyle(orange)
        } else if state.view == nil {
            Text("Connecting…").font(.footnote)
        }
    }
}

private struct Threads: View {
    @ObservedObject var link: WatchLink

    var body: some View {
        let state = link.state
        List {
            Notes(state: state)
            if state.view != nil && state.threads.isEmpty { Text("No conversations yet.") }
            ForEach(state.threads) { thread in
                Button { link.update { $0.show(thread.id) } } label: {
                    VStack(alignment: .leading) {
                        Text(thread.title).lineLimit(2)
                        let about = [thread.label, thread.project].compactMap { $0 }.joined(separator: " · ")
                        if !about.isEmpty {
                            Text(about).font(.caption2).lineLimit(1).foregroundStyle(
                                thread.status == "waiting" ? orange : thread.status == "running" ? lime : .secondary
                            )
                        }
                    }
                }
            }
        }
        .navigationTitle("Tuki")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button { link.update { $0.create() } } label: { Label("New conversation", systemImage: "plus") }
                    .toolbarInk().disabled(state.view == nil || state.busy)
            }
        }
    }
}

private extension View {
    // From watchOS 26, a toolbar button is filled with the tint and its icon gets the same color.
    @ViewBuilder
    func toolbarInk() -> some View {
        if #available(watchOS 26, *) { foregroundStyle(.black) } else { self }
    }
}

// Opens dictation, Scribble or the keyboard directly.
private struct Write<Words: View>: View {
    @ObservedObject var link: WatchLink
    let input: WatchDraft
    @ViewBuilder let label: () -> Words

    var body: some View {
        TextFieldLink(prompt: Text("Message"), label: label) { text in
            link.update { $0.write(text, to: input) }
        }
        .id(input)
    }
}

private struct Projects: View {
    @ObservedObject var link: WatchLink

    var body: some View {
        List {
            Notes(state: link.state)
            Write(link: link, input: WatchDraft()) { Text("No project") }
            ForEach(link.state.view?.projects ?? [], id: \.root) { project in
                Write(link: link, input: WatchDraft(root: project.root)) { Text(project.title) }
            }
        }
        .navigationTitle("New")
    }
}

private struct Message: View {
    @ObservedObject var link: WatchLink

    var body: some View {
        let state = link.state
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                if let draft = state.draft {
                    if let notice = state.notice { Text(notice).font(.footnote).foregroundStyle(orange) }
                    Text(draft.text)
                    Button("Send") { link.update { $0.confirm() } }
                        .buttonStyle(.borderedProminent).foregroundStyle(.black).disabled(state.busy)
                    Write(link: link, input: draft) { Text("Change").frame(maxWidth: .infinity) }
                } else if let text = state.pending?.text {
                    Sent(text: text)
                    Text("Sending…").foregroundStyle(lime)
                }
            }
        }
        .navigationTitle(state.open == nil ? "New" : "Send?")
    }
}

private struct Sent: View {
    let text: String

    var body: some View {
        Text(text).font(.callout).padding(8)
            .background(pink.opacity(0.28), in: RoundedRectangle(cornerRadius: 10))
            .frame(maxWidth: .infinity, alignment: .trailing).padding(.leading, 16)
    }
}

// The newest message or request on screen. An answer that grows keeps the reading position.
private struct Position: Hashable {
    let sending: String?
    let ask: String?
    let field: String?
    let role: String?
    let question: String?
}

private struct Conversation: View {
    @ObservedObject var link: WatchLink

    var body: some View {
        let state = link.state
        let detail = state.detail
        let sending = state.pending?.action == .send ? state.pending?.text : nil
        ScrollViewReader { scroll in
            ScrollView {
                VStack(alignment: .leading, spacing: 8) {
                    if let detail { content(detail, sending: sending) }
                    else {
                        Notes(state: state)
                        if state.view != nil && state.trouble == nil { Text("Opening…") }
                    }
                }
            }
            // Any bottom padding ends the scroll view above the bar, so its buttons never cover text.
            .padding(.bottom, detail?.ask == nil ? 1 : 0)
            .onChange(of: Position(
                sending: sending, ask: detail?.ask?.id, field: state.field?.name,
                role: detail?.messages.last?.role, question: detail?.messages.last { $0.role == "user" }?.text
            ), initial: true) {
                DispatchQueue.main.async { scroll.scrollTo("latest", anchor: .top) }
            }
        }
        .navigationTitle(state.title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if let detail, detail.ask == nil {
                ToolbarItemGroup(placement: .bottomBar) {
                    if detail.canStop {
                        Button("Stop") { link.act(.stop, on: detail) }.toolbarInk().disabled(state.busy)
                    } else if detail.canSend && sending == nil {
                        Write(link: link, input: detail.reply) { Label("Reply", systemImage: "mic.fill") }
                            .toolbarInk().disabled(state.busy)
                    }
                    Spacer()
                    if let answer = detail.answer { Listen(reading: link.reading, text: answer).toolbarInk() }
                }
            }
        }
    }

    @ViewBuilder
    private func content(_ detail: WatchUpdate.Detail, sending: String?) -> some View {
        let state = link.state
        let marked = sending == nil && detail.ask == nil ? detail.messages.count - 1 : -1
        ForEach(Array(detail.messages.enumerated()), id: \.offset) { index, message in
            Group {
                if message.role == "user" { Sent(text: message.text) }
                else { Text(message.text).font(.callout).foregroundStyle(message.role == "notice" ? orange : .primary) }
            }
            .id(index == marked ? "latest" : "message \(index)")
        }
        if detail.messages.isEmpty && detail.canSend && sending == nil { Text("No messages yet.") }
        if let sending {
            Sent(text: sending).id("latest")
            Text("Sending…").foregroundStyle(lime)
        }
        if let ask = detail.ask, let prompt = detail.prompt { asked(ask, prompt: prompt) }
        else if let doing = detail.doing { Text(doing).foregroundStyle(lime) }
        if detail.held > 0 {
            Text(detail.held == 1 ? "1 message is waiting." : "\(detail.held) messages are waiting.")
            Button("Send waiting messages") { link.act(.resume, on: detail) }.disabled(state.busy)
        }
        Notes(state: state)
        Button("Open on iPhone") { link.act(.phone, on: detail) }.disabled(state.busy)
    }

    @ViewBuilder
    private func asked(_ ask: WatchUpdate.Ask, prompt: WatchPrompt) -> some View {
        let state = link.state
        Text(ask.title).font(.headline).foregroundStyle(orange).id("latest")
        if !ask.detail.isEmpty {
            Text(ask.detail).font(.system(.footnote, design: .monospaced)).padding(6)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(.white.opacity(0.1), in: RoundedRectangle(cornerRadius: 8))
        }
        if !ask.canAllow { Text("Open this on your iPhone to see all of it.").font(.footnote) }
        Group {
            if ask.type == "permission" {
                if ask.canAllow {
                    Button("Allow once") { link.update { $0.respond(to: prompt, allow: true) } }
                        .buttonStyle(.borderedProminent).foregroundStyle(.black)
                }
                Button("Deny") { link.update { $0.respond(to: prompt, allow: false) } }
            } else {
                if let field = state.field {
                    Text(field.title).font(.callout)
                    if let options = field.options {
                        ForEach(options, id: \.value) { option in
                            Button(option.title) { link.update { $0.answer(option.value, to: prompt, field: field.name) } }
                                .lineLimit(nil).fixedSize(horizontal: false, vertical: true)
                        }
                    } else {
                        TextFieldLink("Answer", prompt: Text("Answer")) { text in
                            link.update { $0.answer(text, to: prompt, field: field.name) }
                        }
                    }
                    if let custom = field.custom {
                        TextFieldLink(custom.title, prompt: Text(field.title)) { text in
                            link.update { $0.answer(text, to: prompt, field: custom.name) }
                        }
                        .lineLimit(nil).fixedSize(horizontal: false, vertical: true)
                    }
                    if field.optional { Button("Skip") { link.update { $0.answer(nil, to: prompt, field: field.name) } } }
                }
                Button("Decline") { link.update { $0.respond(to: prompt, allow: nil) } }
            }
        }
        .id(prompt)
        .id(state.field?.name)
        .disabled(state.busy)
    }
}

private struct Listen: View {
    @ObservedObject var reading: Reading
    let text: String

    var body: some View {
        Button {
            if reading.speaking { reading.stop() } else { reading.read(text) }
        } label: {
            reading.speaking ? Label("Stop listening", systemImage: "stop.fill") : Label("Listen", systemImage: "speaker.wave.2.fill")
        }
    }
}
