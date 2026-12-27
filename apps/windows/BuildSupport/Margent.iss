[Setup]
AppId={{5DC77662-184E-459C-B22D-9F17FF06D33C}
AppName=Margent
AppVersion={#AppVersion}
SetupIconFile=..\Assets\Margent.ico
VersionInfoVersion={#AppVersion}
VersionInfoDescription=Margent for Windows
DefaultDirName={localappdata}\Programs\Margent
DefaultGroupName=Margent
DisableProgramGroupPage=yes
UninstallDisplayIcon={app}\Margent.exe
OutputBaseFilename=Margent-{#AppVersion}-windows-x64
PrivilegesRequired=lowest
ArchitecturesAllowed=x64os
ArchitecturesInstallIn64BitMode=x64os
MinVersion=10.0.22000
WizardStyle=modern
Compression=lzma2
SolidCompression=yes
CloseApplications=yes
RestartApplications=no

[Files]
Source: "{#WebViewBootstrapper}"; DestName: "MicrosoftEdgeWebview2Setup.exe"; Flags: dontcopy
Source: "{#AppFiles}\*"; DestDir: "{app}"; Excludes: "*.pdb"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\Margent"; Filename: "{app}\Margent.exe"

[Run]
Filename: "{app}\Margent.exe"; Description: "Launch Margent"; Flags: nowait postinstall skipifsilent

[Code]
const
  WebViewClient = 'Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';

function HasWebViewVersion(RootKey: Integer): Boolean;
var
  Version: String;
begin
  Result := RegQueryStringValue(RootKey, WebViewClient, 'pv', Version)
    and (Trim(Version) <> '') and (Version <> '0.0.0.0');
end;

function HasWebView: Boolean;
begin
  Result := HasWebViewVersion(HKLM32) or HasWebViewVersion(HKCU);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  ExitCode: Integer;
begin
  Result := '';
  if HasWebView then
    Exit;
  ExtractTemporaryFile('MicrosoftEdgeWebview2Setup.exe');
  if not Exec(ExpandConstant('{tmp}\MicrosoftEdgeWebview2Setup.exe'),
    '/silent /install', '', SW_HIDE, ewWaitUntilTerminated, ExitCode) then
  begin
    Result := 'Margent could not start the Microsoft Edge WebView2 Runtime installer.';
    Exit;
  end;
  if not HasWebView then
    Result := Format('Microsoft Edge WebView2 Runtime could not be installed (code %d). Check your connection and retry.', [ExitCode]);
end;
