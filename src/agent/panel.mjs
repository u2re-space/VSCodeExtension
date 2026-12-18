import { agentHtml } from './html.mjs';

const nonce32 = () => {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    let text = '';
    for (let i = 0; i < 32; i++) {
        text += alphabet.charAt(Math.floor(Math.random() * alphabet.length));
    }
    return text;
};

export class AgentViewProvider {
    static viewType = 'vext.agentView';

    constructor(extensionUri, session) {
        this._extensionUri = extensionUri;
        this._session = session;
    }

    resolveWebviewView(webviewView) {
        const webview = webviewView.webview;
        const vscode = this._session.vscode;
        webview.options = { enableScripts: true, localResourceRoots: [this._extensionUri] };
        const nonce = nonce32();
        const cssHref = String(webview.asWebviewUri(vscode.Uri.joinPath(this._extensionUri, 'icons', 'webview.css')));
        // The script of the panel is a **bundle**: it lives in `icons/` and imports the
        // helpers of `src/`, and the `src/` tree is not shipped with the extension. So
        // the page takes the bundle of it from `dist/`.
        const scriptHref = String(webview.asWebviewUri(vscode.Uri.joinPath(this._extensionUri, 'dist', 'agent-panel.mjs')));
        // The theme of the panel: `native` follows the theme of the editor itself, so the
        // panel looks like a part of the workbench and never fights with it.
        const theme = this._session.theme?.() ?? 'native';
        webview.html = agentHtml({ cssHref, scriptHref, nonce, cspSource: webview.cspSource, theme });
        this._session.attach(webview);
        const disposable = webview.onDidReceiveMessage((message) => {
            void Promise.try(() => this._session.onWebview(message))
                .catch((error) => console.error(error));
        });
        webviewView.onDidDispose(() => {
            disposable.dispose();
            this._session.detach(webview);
        });
    }
}
