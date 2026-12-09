#define FrozenIcon "resources\app\electron\icons\yuki-desktop-frozen-block-v10.ico"

[Setup]
AppId={{0C2748F9-59A4-49FA-ADC3-B442D6AC6937}
AppName=Yuki · 雪
AppVersion={#AppVersion}
AppPublisher=Yuki
AppPublisherURL=https://meursault1010.github.io/desktop-pet/
AppUpdatesURL=https://github.com/Meursault1010/desktop-pet/releases/latest
DefaultDirName={localappdata}\Programs\Yuki Desktop
DisableDirPage=no
DisableProgramGroupPage=yes
DisableWelcomePage=no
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

[Languages]
Name: "zh"; MessagesFile: "{#ChineseMessages}"

[Messages]
zh.SetupWindowTitle=%1 安装向导
zh.WelcomeLabel1=你好呀，我是雪
zh.WelcomeLabel2=把 Yuki 安装到你的桌面。%n%n接下来可以选安装位置和桌面快捷方式。
zh.FinishedHeading=雪已经准备好啦
zh.FinishedLabelNoIcons=安装完成。下次可以从 Windows 开始菜单打开 Yuki。

[Tasks]
Name: "desktopicon"; Description: "在桌面放一个 Yuki 快捷方式"

[Files]
Source: "{#CandidateDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs; Excludes: "\install-yuki.ps1,\release-manifest.json,\resources\local-model\qwen\*.gguf,\unins*.exe,\unins*.dat"
Source: "{#Artwork}\setup-install.ini"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#ManifestPath}"; DestName: "release-manifest.json"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{userprograms}\Yuki · 雪"; Filename: "{app}\yuki.exe"; WorkingDir: "{app}"; IconFilename: "{app}\{#FrozenIcon}"
Name: "{userdesktop}\Yuki · 雪"; Filename: "{app}\yuki.exe"; WorkingDir: "{app}"; IconFilename: "{app}\{#FrozenIcon}"; Tasks: desktopicon

[Run]
Filename: "{app}\yuki.exe"; WorkingDir: "{app}"; Description: "打开 Yuki，和雪打个招呼"; Flags: nowait postinstall skipifsilent

[Code]
const
  ReparsePoint = $400;
  RunKey = 'Software\Microsoft\Windows\CurrentVersion\Run';

var
  PurgeProfile: Boolean;

function GetFileAttributes(FileName: String): LongWord;
  external 'GetFileAttributesW@kernel32.dll stdcall';

function IsLinkOrUnreadable(const FileName: String): Boolean;
var
  Attributes: LongWord;
begin
  Attributes := GetFileAttributes(FileName);
  Result := (Attributes = $FFFFFFFF) or ((Attributes and ReparsePoint) <> 0);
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
