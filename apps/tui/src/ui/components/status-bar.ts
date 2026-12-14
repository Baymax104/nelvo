import { Container, Loader, Spacer, Text, type TUI } from "@earendil-works/pi-tui"
import { accent, failure, messagePadding, muted } from "../theme.ts"

export class StatusBar extends Container {
    private loader?: Loader
    private readonly tui: TUI

    constructor(tui: TUI) {
        super()
        this.tui = tui
    }

    showWorking(): void {
        if (this.loader) {
            return
        }
        this.clear()
        this.loader = new Loader(this.tui, accent, muted, "Working...")
        this.addChild(this.loader)
    }

    showStatus(message: string, hasReply: boolean, error = false): void {
        this.loader?.stop()
        this.loader = undefined
        this.clear()
        if (!hasReply) {
            this.addChild(new Spacer(1))
        }
        if (message) {
            this.addChild(new Text(error ? failure(message) : muted(message), messagePadding, 0))
        }
    }

    dispose() {
        this.loader?.stop()
    }
}
