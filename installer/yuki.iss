#define FrozenIcon "resources\app\electron\icons\yuki-desktop-frozen-block-v10.ico"
#ifndef SetupGuid
  #define SetupGuid "0C2748F9-59A4-49FA-ADC3-B442D6AC6937"
#endif
#ifndef ShortcutName
  #define ShortcutName "Yuki · 雪"
#endif

[Setup]
AppId={{{#SetupGuid}}
AppName=Yuki · 雪
AppVersion={#AppVersion}
AppPublisher=Yuki
AppPublisherURL=https://meursault1010.github.io/desktop-pet/
AppUpdatesURL=https://github.com/Meursault1010/desktop-pet/releases/latest
DefaultDirName={localappdata}\Programs\Yuki Desktop
DisableDirPage=no
DisableProgramGroupPage=yes
DisableWelcomePage=no
DisableFinishedPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64os
ArchitecturesInstallIn64BitMode=x64os
MinVersion=10.0.17763
OutputDir={#BuildOutput}
OutputBaseFilename=yuki-setup-x64-v{#AppVersion}
SetupIconFile=..\console-v2\frontend\electron\icons\yuki-desktop-frozen-block-v10.ico
UninstallDisplayName=Yuki · 雪
UninstallDisplayIcon={app}\yuki.exe
UninstallDisplaySize={#AppSize}
WizardStyle=modern light polar
WizardBackColor=#EEF4F8
WizardImageBackColor=#D7E6F0
WizardImageFile={#Artwork}\welcome.bmp
WizardSmallImageFile={#Artwork}\icon.bmp
WizardSmallImageBackColor=#EEF4F8
ShowLanguageDialog=no
Compression=lzma2/fast
SolidCompression=yes
CloseApplications=yes
RestartApplications=no
UsePreviousTasks=yes
UsePreviousAppDir=yes

[Languages]
Name: "zh"; MessagesFile: "{#ChineseMessages}"

[Messages]
zh.SetupWindowTitle=%1 安装向导
zh.WelcomeLabel1=你好呀，我是雪
zh.WelcomeLabel2=把 Yuki 安装到你的桌面。%n%n接下来可以选安装位置、桌面快捷方式和本地聊天模型。

[Tasks]
Name: "desktopicon"; Description: "在桌面放一个 Yuki 快捷方式"
Name: "localmodel"; Description: "安装本地聊天模型（额外下载约 2.8 GB，可跳过）"; Flags: unchecked

[Files]
Source: "{#CandidateDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs; Excludes: "\install-yuki.ps1,\release-manifest.json,\resources\local-model\qwen\*.gguf,\unins*.exe,\unins*.dat"
Source: "{#Artwork}\setup-install.ini"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#ManifestPath}"; DestName: "release-manifest.json"; DestDir: "{app}"; Flags: ignoreversion
Source: "{tmp}\yuki-local-model.gguf"; DestName: "Qwen3.8-4B-Q4_K_M.gguf"; DestDir: "{userappdata}\yuki\models"; Flags: external uninsneveruninstall ignoreversion; ExternalSize: {#ModelSize}; Tasks: localmodel; Check: ModelWasDownloaded
Source: "{#Artwork}\enable-local-model"; DestDir: "{app}"; Flags: ignoreversion; Tasks: localmodel; Check: IsFreshInstall

[Icons]
Name: "{userprograms}\{#ShortcutName}"; Filename: "{app}\yuki.exe"; WorkingDir: "{app}"; IconFilename: "{app}\{#FrozenIcon}"
Name: "{userdesktop}\{#ShortcutName}"; Filename: "{app}\yuki.exe"; WorkingDir: "{app}"; IconFilename: "{app}\{#FrozenIcon}"; Tasks: desktopicon

[Run]
Filename: "{app}\yuki.exe"; WorkingDir: "{app}"; Flags: nowait skipifsilent

[Code]
const
  ReparsePoint = $400;
  RunKey = 'Software\Microsoft\Windows\CurrentVersion\Run';
  UninstallKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{{#SetupGuid}}_is1';

var
  PurgeProfile: Boolean;
  DownloadPage: TDownloadWizardPage;
  DownloadedModel: Boolean;
  UpgradePage: TInputOptionWizardPage;
  ExistingUninstaller, ExistingDirectory: String;
  UpgradeRequested: Boolean;

function GetFileAttributes(FileName: String): LongWord;
  external 'GetFileAttributesW@kernel32.dll stdcall';

function IsLinkOrUnreadable(const FileName: String): Boolean;
var
  Attributes: LongWord;
begin
  Attributes := GetFileAttributes(FileName);
  Result := (Attributes = $FFFFFFFF) or ((Attributes and ReparsePoint) <> 0);
end;

function RegisteredUninstaller(var Executable, Directory: String): Boolean;
var
  Command, Name: String;
begin
  Result := False;
  if not RegQueryStringValue(HKCU, UninstallKey, 'InstallLocation', Directory) then exit;
  if not RegQueryStringValue(HKCU, UninstallKey, 'UninstallString', Command) then exit;
  if (Length(Command) < 3) or (Command[1] <> '"') or (Command[Length(Command)] <> '"') then exit;
  Executable := Copy(Command, 2, Length(Command) - 2);
  Directory := RemoveBackslashUnlessRoot(Directory);
  Name := ExtractFileName(Executable);
  Result := (CompareText(ExtractFileDir(Executable), Directory) = 0) and
    (Length(Name) = 12) and (CompareText(Copy(Name, 1, 5), 'unins') = 0) and
    (CompareText(ExtractFileExt(Name), '.exe') = 0) and
    (Copy(Name, 6, 1) >= '0') and (Copy(Name, 6, 1) <= '9') and
    (Copy(Name, 7, 1) >= '0') and (Copy(Name, 7, 1) <= '9') and
    (Copy(Name, 8, 1) >= '0') and (Copy(Name, 8, 1) <= '9') and
    FileExists(Executable) and FileExists(ChangeFileExt(Executable, '.dat')) and
    not IsLinkOrUnreadable(Directory) and not IsLinkOrUnreadable(Executable) and
    not IsLinkOrUnreadable(ChangeFileExt(Executable, '.dat'));
end;

function InitializeSetup: Boolean;
var
  Index: Integer;
begin
  Result := True;
  for Index := 1 to ParamCount do
    if CompareText(ParamStr(Index), '/UPDATE') = 0 then UpgradeRequested := True;
  if RegisteredUninstaller(ExistingUninstaller, ExistingDirectory) then begin
    Result := UpgradeRequested or not WizardSilent;
  end else ExistingDirectory := '';
end;

procedure InitializeWizard;
begin
  if (ExistingDirectory <> '') and not UpgradeRequested then begin
    UpgradePage := CreateInputOptionPage(wpWelcome, '已找到 Yuki', '请选择要进行的操作',
      '当前安装位于 ' + ExistingDirectory, True, False);
    UpgradePage.Add('升级并保留聊天、设置和本地模型');
    UpgradePage.Add('打开卸载向导');
    UpgradePage.SelectedValueIndex := 0;
  end;
  if ExistingDirectory <> '' then WizardForm.DirEdit.Text := ExistingDirectory;
  DownloadPage := CreateDownloadPage('准备本地聊天模型', '下载完成后会核对文件，再继续安装。', nil);
  DownloadPage.ShowBaseNameInsteadOfUrl := True;
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := (ExistingDirectory <> '') and ((PageID = wpSelectDir) or (PageID = wpSelectTasks));
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  Code: Integer;
begin
  Result := True;
  if UpgradePage = nil then exit;
  if (CurPageID = UpgradePage.ID) and (UpgradePage.SelectedValueIndex = 1) then begin
    Result := False;
    if Exec(ExistingUninstaller, '', ExpandConstant('{win}'), SW_SHOWNORMAL, ewNoWait, Code) then begin
      WizardForm.OnCloseQuery := nil;
      WizardForm.Close;
    end else
      MsgBox('无法打开 Yuki 卸载向导。请从 Windows「已安装的应用」重试。', mbError, MB_OK);
  end;
end;

function ModelWasDownloaded: Boolean;
begin
  Result := DownloadedModel;
end;

function IsFreshInstall: Boolean;
begin
  Result := ExistingDirectory = '';
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  ExistingModel, Profile: String;
  TemporaryFree, TemporarySize, ProfileFree, ProfileSize: Int64;
begin
  Result := '';
  if ExistingDirectory <> '' then begin
    if CompareText(RemoveBackslashUnlessRoot(ExpandConstant('{app}')), ExistingDirectory) <> 0 then
      Result := '请在现有的 Yuki 安装目录中升级。';
    exit;
  end;
  if not WizardIsTaskSelected('localmodel') then exit;
  Profile := ExpandConstant('{userappdata}');
  ExistingModel := AddBackslash(Profile) + 'yuki\models\Qwen3.8-4B-Q4_K_M.gguf';
  if FileExists(ExistingModel) and not IsLinkOrUnreadable(ExistingModel) then
    if CompareText(GetSHA256OfFile(ExistingModel), '{#ModelHash}') = 0 then exit;
  if DownloadedModel then exit;
  if GetSpaceOnDisk64(ExpandConstant('{tmp}'), TemporaryFree, TemporarySize) and
     GetSpaceOnDisk64(Profile, ProfileFree, ProfileSize) then
    if (TemporaryFree < {#ModelSize}) or (ProfileFree < {#ModelSize}) or
       ((CompareText(ExtractFileDrive(ExpandConstant('{tmp}')), ExtractFileDrive(Profile)) = 0)
        and (TemporaryFree < 2 * Int64({#ModelSize}))) then begin
      Result := '本地模型需要额外磁盘空间。请清理系统盘空间，或返回取消勾选本地模型。';
      exit;
    end;
  DownloadPage.Clear;
  DownloadPage.Add('{#ModelUrl}', 'yuki-local-model.gguf', '{#ModelHash}');
  DownloadPage.Show;
  try
    try
      DownloadPage.Download;
      DownloadedModel := True;
    except
      Result := '本地模型下载未完成。可重试，或返回取消勾选本地模型。' + #13#10 + GetExceptionMessage;
    end;
  finally
    DownloadPage.Hide;
  end;
end;

// Setup overlays existing files. Reclaim only known obsolete release bytes.
// Never follow a link, remove a whole subtree or touch a customized file.
procedure RetireOriginal(const Relative, Digest: String);
var
  Root, Target, Parent: String;
begin
  Root := RemoveBackslashUnlessRoot(ExpandConstant('{app}'));
  Target := AddBackslash(Root) + Relative;
  Parent := Target;
  repeat
    if IsLinkOrUnreadable(Parent) then exit;
    Parent := ExtractFileDir(Parent);
  until CompareText(Parent, Root) = 0;
  if IsLinkOrUnreadable(Root) then exit;
  try
    if CompareText(GetSHA256OfFile(Target), Digest) = 0 then
      if DeleteFile(Target) then begin
        Parent := ExtractFileDir(Target);
        while (CompareText(Parent, Root) <> 0) and RemoveDir(Parent) do
          Parent := ExtractFileDir(Parent);
      end;
  except
    Log('Retained an inaccessible old resource.');
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if (CurStep <> ssPostInstall) or (ExistingDirectory = '') then exit;
  #include "retired-1.1.10.iss"
end;

function RemoveProfile(const Directory: String): Boolean;
var
  Entry: TFindRec;
  Child: String;
begin
  Result := True;
  if not DirExists(Directory) then exit;
  if IsLinkOrUnreadable(Directory) then begin
    Result := False;
    exit;
  end;
  if FindFirst(AddBackslash(Directory) + '*', Entry) then begin
    try
      repeat
        if (Entry.Name <> '.') and (Entry.Name <> '..') then begin
          Child := AddBackslash(Directory) + Entry.Name;
          if (Entry.Attributes and ReparsePoint) <> 0 then
            Result := False
          else if (Entry.Attributes and FILE_ATTRIBUTE_DIRECTORY) <> 0 then begin
            if not RemoveProfile(Child) then Result := False;
          end else if not DeleteFile(Child) then
            Result := False;
        end;
      until not FindNext(Entry);
    finally
      FindClose(Entry);
    end;
  end;
  if not RemoveDir(Directory) then Result := False;
end;

procedure RemoveYukiAutostart;
var
  Entry: String;
  Exe: String;
begin
  Exe := ExpandConstant('{app}\yuki.exe');
  if RegQueryStringValue(HKCU, RunKey, 'yuki', Entry) then
    if (CompareText(Entry, Exe) = 0) or (CompareText(Entry, '"' + Exe + '"') = 0) then
      RegDeleteValue(HKCU, RunKey, 'yuki');
end;

procedure InitializeUninstallProgressForm;
begin
  UninstallProgressForm.Caption := 'Yuki · 雪卸载向导';
  UninstallProgressForm.PageNameLabel.Caption := '雪要离开桌面啦';
  UninstallProgressForm.PageDescriptionLabel.Caption := '正在移除 Yuki 和它创建的快捷方式。';
end;

procedure RemoveUpdateFiles(const Root: String);
var
  ListPath, Relative, Part, Parent, Target: String;
  Lines: TArrayOfString;
  Index, Slash: Integer;
  Valid: Boolean;
begin
  ListPath := AddBackslash(Root) + '.yuki-update-files.txt';
  if IsLinkOrUnreadable(Root) or IsLinkOrUnreadable(ListPath) then exit;
  if not LoadStringsFromFile(ListPath, Lines) then exit;
  for Index := 0 to GetArrayLength(Lines) - 1 do begin
    Relative := Lines[Index];
    Valid := (Relative <> '') and (Pos('\', Relative) = 0) and (Pos(':', Relative) = 0) and
      (Pos('*', Relative) = 0) and (Pos('?', Relative) = 0);
    Parent := Root;
    while Valid do begin
      Slash := Pos('/', Relative);
      if Slash = 0 then Part := Relative else Part := Copy(Relative, 1, Slash - 1);
      Valid := (Length(Part) > 0) and (Trim(Part) = Part);
      if not Valid then break;
      Valid := Part[Length(Part)] <> '.';
      if not Valid then break;
      Target := AddBackslash(Parent) + Part;
      if IsLinkOrUnreadable(Target) then break;
      if Slash = 0 then begin
        if FileExists(Target) then
          if DeleteFile(Target) then begin
            while (CompareText(Parent, Root) <> 0) and RemoveDir(Parent) do
              Parent := ExtractFileDir(Parent);
          end;
        break;
      end;
      Parent := Target;
      Relative := Copy(Relative, Slash + 1, Length(Relative));
    end;
  end;
  DeleteFile(ListPath);
end;

procedure CurUninstallStepChanged(Step: TUninstallStep);
var
  ProfileRoot, LegacyParent, LegacyRoot: String;
  Cleaned: Boolean;
begin
  if Step = usUninstall then begin
    RemoveYukiAutostart;
    if not UninstallSilent then
      PurgeProfile := MsgBox(
        '也要删除这台电脑上的 Yuki 聊天、待办、设置和已导入的本地模型吗？' + #13#10 + #13#10 +
        '选择「否」会保留这些资料，方便以后重新安装。选择「是」后无法恢复。',
        mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES;
    RemoveUpdateFiles(ExpandConstant('{app}'));
  end;
  if (Step = usPostUninstall) and PurgeProfile then begin
    ProfileRoot := ExpandConstant('{userappdata}\yuki');
    LegacyParent := ExpandConstant('{localappdata}\XiaoJu');
    LegacyRoot := AddBackslash(LegacyParent) + 'DesktopPet';
    Cleaned := RemoveProfile(ProfileRoot);
    if DirExists(LegacyRoot) then
      if IsLinkOrUnreadable(LegacyParent) then Cleaned := False
      else if not RemoveProfile(LegacyRoot) then Cleaned := False;
    if not Cleaned then MsgBox('程序已卸载，但有部分资料无法删除。请先关闭仍在使用这些资料的程序。', mbInformation, MB_OK);
  end;
end;
