
import * as vscode from 'vscode';
import { execFile } from 'child_process';
interface GitRepository {
    rootUri: vscode.Uri;
    state: {
        onDidChange: vscode.Event<void>;
    };
}

interface GitApi {
    repositories: GitRepository[];
    onDidOpenRepository: vscode.Event<GitRepository>;
    onDidCloseRepository: vscode.Event<GitRepository>;
}

interface GitExtensionExports {
    getAPI(version: 1): GitApi;
}

interface GitChanges {
    repository: string;
    remote: string | null;
    files: string[];
    additions: number;
    deletions: number;
    diff: string;
}

function runGit(
    args: string[],
    cwd: string
): Promise<string> {
    return new Promise((resolve, reject) => {
        execFile(
            'git',
            args,
            {
                cwd,
                maxBuffer: 5 * 1024 * 1024,
                windowsHide: true
            },
            (error, stdout, stderr) => {
                if (error) {
                    reject(new Error(stderr || error.message));
                    return;
                }

                resolve(stdout);
            }
        );
    });
}

function escapeHtml(value: string): string {
    return value.replace(/[&<>"']/g, (character) => {
        const entities: Record<string, string> = {
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#39;'
        };

        return entities[character];
    });
}


interface BasicGenerationResult {
    commitMessage: string;
    changelog: string;
    evidence: string[];
}



function generateBasicCommit(changes: GitChanges): BasicGenerationResult {
    const files = changes.files;
    const diffLines = changes.diff.split(/\r?\n/);

    const addedLines: string[] = [];
    const removedLines: string[] = [];

    for (const line of diffLines) {
        if (line.startsWith('+++') || line.startsWith('---')) {
            continue;
        }

        if (line.startsWith('+')) {
            addedLines.push(line.slice(1).trim());
        } else if (line.startsWith('-')) {
            removedLines.push(line.slice(1).trim());
        }
    }

    const onlyDocs = files.length > 0 && files.every(file =>
        /\.(md|mdx|rst|txt)$/i.test(file) ||
        /(^|\/)docs?\//i.test(file)
    );

    const onlyTests = files.length > 0 && files.every(file =>
        /(^|\/)(__tests__|tests?|spec)\//i.test(file) ||
        /\.(test|spec)\.[^.]+$/i.test(file)
    );

    const dependencyFiles = [
        'package.json',
        'package-lock.json',
        'yarn.lock',
        'pnpm-lock.yaml',
        'requirements.txt',
        'pyproject.toml',
        'cargo.toml',
        'cargo.lock'
    ];

    const hasDependencyChanges = files.some(file =>
        dependencyFiles.includes(file.split(/[\\/]/).pop()?.toLowerCase() || '')
    );

    const configFiles = files.filter(file =>
        /\.(json|ya?ml|toml|ini)$/i.test(file) ||
        /(^|\/)(\.github|\.vscode)\//i.test(file)
    );

    // Detect newly introduced declarations.
    const declarationPatterns = [
        /^\s*export\s+(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/,
        /^\s*(?:export\s+)?class\s+([A-Za-z_$][\w$]*)/,
        /^\s*export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/,
        /^\s*interface\s+([A-Za-z_$][\w$]*)/,
        /^\s*type\s+([A-Za-z_$][\w$]*)\s*=/
    ];

    const newDeclarations: string[] = [];

    for (const line of addedLines) {
        for (const pattern of declarationPatterns) {
            const match = line.match(pattern);

            if (match?.[1]) {
                newDeclarations.push(match[1]);
                break;
            }
        }
    }

    const uniqueDeclarations = [...new Set(newDeclarations)];

    const hasNewFile = changes.diff.includes('--- /dev/null');
    const hasDeletedFile = changes.diff.includes('+++ /dev/null');

    let type = 'chore';
    let summary = 'update staged changes';
    let reason = 'General source changes detected.';

    if (onlyDocs) {
        type = 'docs';
        summary = 'update documentation';
        reason = 'All staged files are documentation files.';
    } else if (onlyTests) {
        type = 'test';
        summary = 'update tests';
        reason = 'All staged files are test-related files.';
    } else if (hasDependencyChanges) {
        type = 'build';
        summary = 'update project dependencies';
        reason = 'Dependency manifest or lockfile changes detected.';
    } else if (hasNewFile) {
        type = 'feat';
        summary = files.length === 1
            ? `add ${files[0].split(/[\\/]/).pop()}`
            : `add ${files.length} files`;
        reason = 'A new file was detected in the staged diff.';
    } else if (uniqueDeclarations.length > 0) {
        type = 'feat';

        const firstDeclaration = uniqueDeclarations[0];

        summary = `add ${firstDeclaration}`;

        if (uniqueDeclarations.length > 1) {
            summary += ` and ${uniqueDeclarations.length - 1} more declaration(s)`;
        }

        reason = 'New function, class, interface, or exported declaration detected.';
    } else if (hasDeletedFile) {
        type = 'chore';
        summary = 'remove staged file content';
        reason = 'File deletion detected in the staged diff.';
    } else if (configFiles.length === files.length && files.length > 0) {
        type = 'chore';
        summary = 'update configuration';
        reason = 'Configuration file changes detected.';
    } else {
        const fileName = files.length === 1
            ? files[0].split(/[\\/]/).pop() || 'source files'
            : `${files.length} source files`;

        summary = `update ${fileName}`;
    }

    const commitMessage = `${type}: ${summary}`;

    const changelogHeading =
        type === 'feat' ? 'Added' :
        type === 'fix' ? 'Fixed' :
        type === 'docs' ? 'Documentation' :
        type === 'test' ? 'Tests' :
        type === 'build' ? 'Build and dependencies' :
        'Changed';

    const changelogItems = files.slice(0, 12).map(
        file => `- Updated \`${file}\`.`
    );

    if (files.length > 12) {
        changelogItems.push(
            `- And ${files.length - 12} additional file(s).`
        );
    }

    const changelog = [
        `### ${changelogHeading}`,
        ...changelogItems
    ].join('\n');

    const evidence = [
        `Analyzed ${files.length} staged file(s).`,
        `Diff statistics: +${changes.additions} additions, -${changes.deletions} deletions.`,
        `Detected ${addedLines.length} added and ${removedLines.length} removed lines.`,
        reason
    ];

    if (uniqueDeclarations.length > 0) {
        evidence.push(
            `New declarations: ${uniqueDeclarations.join(', ')}`
        );
    }

    if (hasNewFile) {
        evidence.push('New file creation detected.');
    }

    if (hasDeletedFile) {
        evidence.push('File deletion detected.');
    }

    if (addedLines.length > 0) {
        evidence.push(
            `Added line example: ${addedLines[0].slice(0, 120)}`
        );
    }

    if (removedLines.length > 0) {
        evidence.push(
            `Removed line example: ${removedLines[0].slice(0, 120)}`
        );
    }

    evidence.push(...files.slice(0, 12));

    return {
        commitMessage,
        changelog,
        evidence
    };
}



export function activate(context: vscode.ExtensionContext) {
    console.log('GitScribe is now active.');

    const provider = new GitScribeProvider();

    context.subscriptions.push(
        vscode.window.registerWebviewViewProvider(
            'gitscribe.mainView',
            provider
        )
    );
}

class GitScribeProvider implements vscode.WebviewViewProvider {
    private view?: vscode.WebviewView;

    private currentChanges?: GitChanges;

    private selectedRepositoryPath?: string;

    private selectedMode = 'basic';

    private gitApi?: GitApi;

    private viewSubscriptions: vscode.Disposable[] = [];

    private repositoryListeners = new Map<
       string,
       vscode.Disposable
     >();

    resolveWebviewView(webviewView: vscode.WebviewView): void {
        this.view = webviewView;

        webviewView.webview.options = {
            enableScripts: true
        };

        webviewView.onDidDispose(() => {
    this.viewSubscriptions.forEach(item => item.dispose());
    this.repositoryListeners.forEach(item => item.dispose());

    this.viewSubscriptions = [];
    this.repositoryListeners.clear(); 
});

        webviewView.webview.html = this.getHtml();

        webviewView.webview.onDidReceiveMessage(async (message) => {
            // The webview may finish loading after Git monitoring starts.
            // Resend the repository list once its script is ready.
            if (message.command === 'webviewReady') {
                this.updateRepositoryList();
                await this.refreshChanges();
                return;
            }

            if (message.command === 'refresh') {
                await this.refreshChanges();
            }
            if (message.command === 'cloneRepository') {
             const repositoryUrl = await vscode.window.showInputBox({
            title: 'Clone Git Repository',
            prompt: 'Enter a Git repository URL',
            placeHolder: 'https://github.com/username/repository.git',
            ignoreFocusOut: true,
            validateInput: (value) => {
            const url = value.trim();

            if (!url) {
                return 'Repository URL is required.';
            }

            const validHttps = /^https:\/\/.+\/.+/i.test(url);
            const validSsh = /^ssh:\/\/.+/i.test(url);
            const validScp = /^git@[^:]+:.+\/.+/i.test(url);

            if (!validHttps && !validSsh && !validScp) {
                return 'Enter a valid HTTPS or SSH Git repository URL.';
            }

            return null;
            }
        });

        if (!repositoryUrl) {
            return;
        }

        try {
            await vscode.commands.executeCommand(
                'git.clone',
                repositoryUrl.trim()
            );
        } catch (error) {
            vscode.window.showErrorMessage(
                `GitScribe: Clone failed: ${
                    error instanceof Error ? error.message : String(error)
                    }`
                );
            }
            }   

            if (message.command === 'selectRepository') {
                const requestedPath = message.path;
                const isOpenRepository = this.gitApi?.repositories.some(
                    repository => repository.rootUri.fsPath === requestedPath
                );

                if (isOpenRepository) {
                    this.selectedRepositoryPath = requestedPath;
                    await this.refreshChanges();
                }
            }

            if (message.command === 'generateCommit') {
                console.log('GitScribe: Generate command received');
                console.log('[GitScribe] Generate command received');
                console.log('[GitScribe] Selected mode:', this.selectedMode);
                console.log('[GitScribe] Current changes:', this.currentChanges);
                if (this.selectedMode !== 'basic') {
                    vscode.window.showInformationMessage(
                        'Local AI and Cloud AI generation are not available yet. Select Basic Mode.'
                    );
                    this.view?.webview.postMessage({
                        command: 'generationError'
                    });
                    return;
                }

                if (!this.currentChanges || this.currentChanges.files.length === 0) {
                    vscode.window.showWarningMessage(
                        'GitScribe: Stage at least one change before generating a commit message.'
                    );
                    // Always release the webview button, even when there is
                    // nothing staged to generate from.
                    this.view?.webview.postMessage({
                        command: 'generationError'
                    });
                    return;
                }

                try {
                    const result = generateBasicCommit(this.currentChanges);
                    this.view?.webview.postMessage({
                        command: 'generationResult',
                        ...result
                    });
                } catch (error) {
                    vscode.window.showErrorMessage(
                        `GitScribe generation failed: ${error instanceof Error ? error.message : String(error)}`
                    );
                    this.view?.webview.postMessage({
                        command: 'generationError'
                    });
                }
            }

            if (message.command === 'selectMode') {
                const modes: Record<string, string> = {
                    basic: 'Basic Mode',
                    local: 'Local AI (Ollama)',
                    cloud: 'Cloud AI'
                };

                const selectedMode = modes[message.mode];
                if (selectedMode) {
                    this.selectedMode = message.mode;
                }

                if (selectedMode) {
                    vscode.window.showInformationMessage(
                        `GitScribe mode selected: ${selectedMode}`
                    );
                }
            }
        });

        void this.initializeGitMonitoring();
    }

    private updateRepositoryList(): void {
        if (!this.gitApi || !this.view) {
            return;
        }

        const repositories = this.gitApi.repositories.map(repository => ({
            path: repository.rootUri.fsPath,
            name: repository.rootUri.fsPath.split(/[\\/]/).pop() ||
                repository.rootUri.fsPath
        }));

        if (
            !this.selectedRepositoryPath ||
            !repositories.some(repository =>
                repository.path === this.selectedRepositoryPath
            )
        ) {
            this.selectedRepositoryPath = repositories[0]?.path;
        }

        this.view.webview.postMessage({
            command: 'updateRepositories',
            repositories,
            selectedRepositoryPath: this.selectedRepositoryPath
        });
    }

    private async initializeGitMonitoring(): Promise<void> {
    const gitExtension =
        vscode.extensions.getExtension<GitExtensionExports>('vscode.git');

    if (!gitExtension) {
        vscode.window.showWarningMessage(
            'GitScribe: VS Code Git extension is unavailable.'
        );
        return;
    }

    try {
        const exports = gitExtension.isActive
            ? gitExtension.exports
            : await gitExtension.activate();

        this.gitApi = exports.getAPI(1);
        this.updateRepositoryList();

        for (const repository of this.gitApi.repositories) {
            this.watchRepository(repository);
        }

        this.view?.webview.postMessage({
            command: 'monitoringStatus',
            active: true
        });

        // Detect repositories opened later.
        this.viewSubscriptions.push(
            this.gitApi.onDidOpenRepository((repository) => {
                this.watchRepository(repository);
                this.updateRepositoryList();
                void this.refreshChanges();
            })
        );

        // Stop watching repositories that are closed.
        this.viewSubscriptions.push(
            this.gitApi.onDidCloseRepository((repository) => {
                const path = repository.rootUri.fsPath;
                this.repositoryListeners.get(path)?.dispose();
                this.repositoryListeners.delete(path);

                if (this.selectedRepositoryPath === path) {
                    this.selectedRepositoryPath = undefined;
                }

                this.updateRepositoryList();
                void this.refreshChanges();
            })
        );

        await this.refreshChanges();

    } catch (error) {
        vscode.window.showErrorMessage(
            `GitScribe Git monitoring failed: ${
                error instanceof Error ? error.message : String(error)
            }`
        );
    }
}

private watchRepository(repository: GitRepository): void {
    const path = repository.rootUri.fsPath;

    if (this.repositoryListeners.has(path)) {
        return;
    }

    const listener = repository.state.onDidChange(() => {
        if (this.selectedRepositoryPath === path) {
            void this.refreshChanges();
        }
    });

    this.repositoryListeners.set(path, listener);
}

    private async refreshChanges(): Promise<void> {
        if (!this.view) {
            return;
        }

        const repositories = this.gitApi?.repositories ?? [];

        if (repositories.length === 0) {
            this.currentChanges = undefined;
            this.view.webview.postMessage({
                command: 'updateStatus',
                success: false,
                message: 'No Git repositories detected.'
            });
            return;
        }

        let selectedRepository = repositories.find(
            repository =>
                repository.rootUri.fsPath === this.selectedRepositoryPath
        );

        if (!selectedRepository) {
            selectedRepository = repositories[0];
            this.selectedRepositoryPath = selectedRepository.rootUri.fsPath;
            this.updateRepositoryList();
        }

        const repository = selectedRepository.rootUri.fsPath;

        try {
            let remote: string | null = null;

            try {
                remote = (
                    await runGit(['remote', 'get-url', 'origin'], repository)
                ).trim();
            } catch {
                remote = null;
            }

            const names = await runGit(
                ['diff', '--cached', '--name-only'],
                repository
            );

            const numstat = await runGit(
                ['diff', '--cached', '--numstat'],
                repository
            );

            const diff = await runGit(
                ['diff', '--cached', '--no-ext-diff', '--unified=3'],
                repository
            );

            const files = names.split(/\r?\n/).filter(Boolean);
            let additions = 0;
            let deletions = 0;

            for (const line of numstat.split(/\r?\n/)) {
                if (!line.trim()) {
                    continue;
                }

                const [added, removed] = line.split('\t');

                if (added !== '-') {
                    additions += Number(added) || 0;
                }

                if (removed !== '-') {
                    deletions += Number(removed) || 0;
                }
            }

            this.currentChanges = {
                repository,
                remote,
                files,
                additions,
                deletions,
                diff
            };

            this.view.webview.postMessage({
                command: 'updateStatus',
                success: true,
                repository,
                remote,
                files,
                additions,
                deletions,
                diffLength: diff.length
            });
        } catch {
            this.currentChanges = undefined;
            this.view.webview.postMessage({
                command: 'updateStatus',
                success: false,
                message: 'Unable to read changes from the selected repository.'
            });
        }
    }

    private getHtml(): string {
        return /* html */ `
            <!DOCTYPE html>
            <html lang="en">
            <head>
                <meta charset="UTF-8">
                <meta name="viewport"
                    content="width=device-width, initial-scale=1.0">

                <meta http-equiv="Content-Security-Policy"
                    content="default-src 'none';
                    style-src 'unsafe-inline';
                    script-src 'unsafe-inline';">

                <title>GitScribe</title>

                <style>
                    * { box-sizing: border-box; }

                    body {
                        padding: 20px;
                        color: var(--vscode-foreground);
                        background: var(--vscode-sideBar-background);
                        font-family: var(--vscode-font-family);
                    }

                    .header { margin-bottom: 28px; }

                    .brand {
                        font-size: 23px;
                        font-weight: 700;
                        letter-spacing: -0.8px;
                    }

                    .brand span {
                        color: var(--vscode-textLink-foreground);
                    }

                    .subtitle {
                        color: var(--vscode-descriptionForeground);
                        font-size: 12px;
                        margin-top: 6px;
                    }

                    .section { margin-bottom: 24px; }

                    .section-title {
                        font-size: 12px;
                        font-weight: 600;
                        margin-bottom: 10px;
                        text-transform: uppercase;
                        letter-spacing: 0.7px;
                    }

                    .panel {
                        padding: 14px;
                        border: 1px solid var(--vscode-panel-border);
                        border-radius: 8px;
                        background: var(--vscode-editor-background);
                    }

                    .status {
                        display: flex;
                        align-items: center;
                        gap: 9px;
                        font-size: 12px;
                    }

                    .dot {
                        width: 8px;
                        height: 8px;
                        border-radius: 50%;
                        background: #d6a64f;
                        flex-shrink: 0;
                    }

                    .dot.active { background: #4caf50; }

                    .description {
                        color: var(--vscode-descriptionForeground);
                        font-size: 12px;
                        line-height: 1.6;
                        margin-top: 10px;
                    }

                    .stats {
                        display: flex;
                        gap: 14px;
                        margin-top: 12px;
                        font-size: 12px;
                    }

                    .added { color: #4caf50; }
                    .removed { color: #f14c4c; }

                    .file-list {
                        margin-top: 12px;
                        padding-left: 17px;
                        font-size: 12px;
                        line-height: 1.8;
                        overflow-wrap: anywhere;
                    }

                    select, button {
                        width: 100%;
                        padding: 9px;
                        border-radius: 5px;
                        font-family: inherit;
                        font-size: 12px;
                    }

                    select {
                        border: 1px solid var(--vscode-dropdown-border);
                        color: var(--vscode-dropdown-foreground);
                        background: var(--vscode-dropdown-background);
                    }

                    textarea {
                        width: 100%;
                        margin-top: 6px;
                        padding: 9px;
                        resize: vertical;
                        border: 1px solid var(--vscode-input-border);
                        border-radius: 5px;
                        color: var(--vscode-input-foreground);
                        background: var(--vscode-input-background);
                        font-family: var(--vscode-font-family);
                        font-size: 12px;
                    }

                    button {
                        margin-top: 12px;
                        border: none;
                        color: var(--vscode-button-foreground);
                        background: var(--vscode-button-background);
                        font-weight: 600;
                        cursor: pointer;
                    }

                    button:hover {
                        background: var(--vscode-button-hoverBackground);
                    }

                    button:disabled {
                        opacity: 0.5;
                        cursor: not-allowed;
                    }

                    .footer {
                        margin-top: 30px;
                        text-align: center;
                        color: var(--vscode-descriptionForeground);
                        font-size: 11px;
                    }
                </style>
            </head>

            <body>
                <div class="header">
                    <div class="brand">Git<span>Scribe</span></div>
                    <div class="subtitle">
                        Evidence-grounded commit intelligence
                    </div>
                </div>

                <div class="section">
                    <div class="section-title">Workspace status</div>

                    <div class="panel">
                        <div class="status">
                            <span class="dot" id="statusDot"></span>
                            <strong id="statusText">Checking repository...</strong>
                        </div>

                        <div class="description">
                            <strong>Select Repository</strong>
                            <select id="repositorySelect">
                                <option value="">No repositories detected</option>
                            </select>
                        </div>

                        <div class="description">
                            <strong>Local Repository</strong>
                            <div id="repository">Detecting repository...</div>
                        </div>

                        <div class="description">
                            <strong>Remote Origin</strong>
                            <div id="remote">Detecting remote...</div>
                        </div>

                        <div id="changeStats"></div>
                        <ul class="file-list" id="fileList"></ul>

                        <button id="cloneButton">
                             Clone Repository from URL
                        </button>

                        <button id="refreshButton">
                            Refresh Changes
                        </button>
                    </div>
                </div>

                <div class="section">
                    <div class="section-title">Mode selector</div>

                    <select id="mode">
                        <option value="basic">Basic Mode</option>
                        <option value="local">Local AI (Ollama)</option>
                        <option value="cloud">Cloud AI</option>
                    </select>

                    <div class="description">
                        Choose how GitScribe will analyze your changes.
                    </div>
                </div>

                <div class="section">
                    <div class="section-title">Commit generation</div>

                    <div class="panel">
                        <div class="description">
                            Generate a commit message from the staged diff.
                            Review and edit the result before using it.
                        </div>

                        <button id="generateButton" disabled>
                            Generate Commit Message
                        </button>

                        <div id="generationPanel" hidden>
                            <div class="description"><strong>Commit message</strong></div>
                            <textarea id="commitMessage" rows="3" spellcheck="false"></textarea>

                            <div class="description"><strong>Changelog preview</strong></div>
                            <textarea id="changelogPreview" rows="6" spellcheck="false"></textarea>

                            <div class="description"><strong>Evidence</strong></div>
                            <ul class="file-list" id="evidenceList"></ul>
                        </div>
                    </div>
                </div>

                <div class="footer">
                    GitScribe v0.0.1 · Built for developers
                </div>

                <script>
                    const vscode = acquireVsCodeApi();

                    const cloneButton = document.getElementById('cloneButton');

                    cloneButton.addEventListener('click', () => {
                    vscode.postMessage({
                    command: 'cloneRepository'
                     });
                });

                    const refreshButton =
                        document.getElementById('refreshButton');

                    refreshButton.addEventListener('click', () => {
                        refreshButton.disabled = true;
                        refreshButton.textContent = 'Refreshing...';

                        vscode.postMessage({ command: 'refresh' });
                    });

                    document.getElementById('mode')
                        .addEventListener('change', (event) => {
                            vscode.postMessage({
                                command: 'selectMode',
                                mode: event.target.value
                            });
                        });

                    const generateButton =
                        document.getElementById('generateButton');

                    generateButton.addEventListener('click', () => {
                        generateButton.disabled = true;
                        generateButton.textContent = 'Generating...';
                        vscode.postMessage({ command: 'generateCommit' });
                    });

                    const repositorySelect =
                        document.getElementById('repositorySelect');

                    repositorySelect.addEventListener('change', () => {
                        vscode.postMessage({
                            command: 'selectRepository',
                            path: repositorySelect.value
                        });
                    });

                    window.addEventListener('message', (event) => {
                        const data = event.data;

                        if (data.command === 'updateRepositories') {
                            repositorySelect.replaceChildren();

                            for (const repo of data.repositories) {
                                const option = document.createElement('option');
                                option.value = repo.path;
                                option.textContent = repo.name;
                                repositorySelect.appendChild(option);
                            }

                            repositorySelect.value =
                                data.selectedRepositoryPath || '';
                            repositorySelect.disabled =
                                data.repositories.length <= 1;
                            return;
                        }

                        if (data.command === 'generationError') {
                            generateButton.disabled = false;
                            generateButton.textContent = 'Generate Commit Message';
                            return;
                        }

                        if (data.command === 'generationResult') {
                            generateButton.disabled = false;
                            generateButton.textContent = 'Regenerate';

                            document.getElementById('generationPanel').hidden = false;
                            document.getElementById('commitMessage').value =
                                data.commitMessage;
                            document.getElementById('changelogPreview').value =
                                data.changelog;

                            const evidenceList =
                                document.getElementById('evidenceList');
                            evidenceList.replaceChildren();

                            for (const evidence of data.evidence) {
                                const item = document.createElement('li');
                                item.textContent = evidence;
                                evidenceList.appendChild(item);
                            }
                            return;
                        }

                        if (data.command !== 'updateStatus') {
                            return;
                        }

                        refreshButton.disabled = false;
                        refreshButton.textContent = 'Refresh Changes';

                        const dot = document.getElementById('statusDot');
                        const statusText =
                            document.getElementById('statusText');

                        const repository =
                            document.getElementById('repository');

                        const stats =
                            document.getElementById('changeStats');

                        const fileList =
                            document.getElementById('fileList');


                        fileList.replaceChildren();
                        stats.replaceChildren();
                        document.getElementById('generationPanel').hidden = true;
                        generateButton.textContent = 'Generate Commit Message';

                        if (!data.success) {
                            dot.classList.remove('active');
                            statusText.textContent = 'Git unavailable';
                            repository.textContent = data.message;
                            document.getElementById('remote').textContent = '';
                            generateButton.disabled = true;
                            return;
                        }

                        dot.classList.add('active');
                        statusText.textContent = 'Git repository detected';

                        repository.textContent = data.repository;

                        const remote = document.getElementById('remote');

                        remote.textContent = data.remote || 'No remote configured';

                        const summary = document.createElement('div');
                        summary.className = 'stats';

                        const additions = document.createElement('span');
                        additions.className = 'added';
                        additions.textContent = '+' + data.additions;

                        const deletions = document.createElement('span');
                        deletions.className = 'removed';
                        deletions.textContent = '-' + data.deletions;

                        summary.append(additions, deletions);
                        stats.appendChild(summary);

                        if (data.files.length === 0) {
                            repository.textContent +=
                                ' · No staged changes.';

                            generateButton.disabled = true;
                        } else {
                            for (const file of data.files) {
                                const item = document.createElement('li');
                                item.textContent = file;
                                fileList.appendChild(item);
                            }

                            generateButton.disabled = false;
                        }
                    });

                    // Tell the extension that the webview can now receive messages.
                    vscode.postMessage({ command: 'webviewReady' });
                </script>
            </body>
            </html>
        `;
    }
}

export function deactivate() {}
