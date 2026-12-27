// One low-privilege AppContainer per listing, one non-breakaway job per step. A fresh SID
// has no network capabilities or rights to any other listing's files.
// https://learn.microsoft.com/windows/win32/secauthz/implementing-an-appcontainer
#include <windows.h>
#include <userenv.h>
#include <sddl.h>
#include <aclapi.h>
#include <algorithm>
#include <array>
#include <filesystem>
#include <memory>
#include <string>
#include <vector>

namespace {
using namespace std;
using filesystem::path;
using Handle = unique_ptr<void, decltype(&CloseHandle)>;
using Local = unique_ptr<void, decltype(&LocalFree)>;
using Sid = unique_ptr<void, decltype(&FreeSid)>;

struct Failure { const char* stage; DWORD error; };

void require(bool valid, const char* stage) {
    if (!valid) throw Failure{stage, GetLastError()};
}

wstring asString(PSID sid) {
    wchar_t* text = nullptr;
    require(ConvertSidToStringSidW(sid, &text), "SID");
    Local memory(text, LocalFree);
    return text;
}

wstring userSid() {
    HANDLE raw = nullptr;
    require(OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &raw), "user");
    Handle token(raw, CloseHandle);
    DWORD size = 0;
    GetTokenInformation(token.get(), TokenUser, nullptr, 0, &size);
    vector<BYTE> user(size);
    require(GetTokenInformation(token.get(), TokenUser, user.data(), size, &size), "user SID");
    return asString(reinterpret_cast<TOKEN_USER*>(user.data())->User.Sid);
}

void checkDirectory(const path& folder, const wstring& user) {
    DWORD attr = GetFileAttributesW(folder.c_str());
    require(attr != INVALID_FILE_ATTRIBUTES && (attr & FILE_ATTRIBUTE_DIRECTORY)
        && !(attr & FILE_ATTRIBUTE_REPARSE_POINT), "directory");
    PSID owner = nullptr;
    PSECURITY_DESCRIPTOR descriptor = nullptr;
    auto error = GetNamedSecurityInfoW(folder.c_str(), SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION,
                                       &owner, nullptr, nullptr, nullptr, &descriptor);
    Local memory(descriptor, LocalFree);
    if (error != ERROR_SUCCESS) throw Failure{"owner", error};
    if (!owner || asString(owner) != user) throw Failure{"directory owner", ERROR_INVALID_OWNER};
}

// An elevated token's default owner can be a group. Set the individual owner at
// creation so that all later checks, including abandoned-workspace cleanup, stay strict.
// Never take ownership of, or change permissions on, an existing directory.
void createFolder(const path& folder, const wstring& user, const wstring& extra, bool sharedParent = false) {
    wstring acl = L"O:" + user + L"D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;" + user + L")" + extra;
    PSECURITY_DESCRIPTOR descriptor = nullptr;
    require(ConvertStringSecurityDescriptorToSecurityDescriptorW(
        acl.c_str(), SDDL_REVISION_1, &descriptor, nullptr), "descriptor");
    Local memory(descriptor, LocalFree);
    SECURITY_ATTRIBUTES security{sizeof(security), descriptor, FALSE};
    if (!CreateDirectoryW(folder.c_str(), &security)) {
        auto error = GetLastError();
        if (!sharedParent || error != ERROR_ALREADY_EXISTS) throw Failure{"create", error};
    }
}

void createWorkspaceFolder(const path& folder, const wstring& user, PSID sid, bool writable) {
    wstring acl = writable ? L"(A;OICI;0x1201ff" : L"(A;OICI;GRGX";
    acl += L";;;" + asString(sid) + L")";
    if (writable) {
        acl += L"(A;OICIIO;SD;;;" + asString(sid) + L")S:(ML;OICI;NW;;;LW)";
    }
    createFolder(folder, user, acl);
}

struct Profile {
    wstring name;
    explicit Profile(const wstring& id) : name(L"Margent.Verify." + id) {
        PSID raw = nullptr;
        HRESULT hr = CreateAppContainerProfile(name.c_str(), name.c_str(), name.c_str(), nullptr, 0, &raw);
        if (FAILED(hr)) throw Failure{"profile", static_cast<DWORD>(hr)};
        FreeSid(raw);
    }
    ~Profile() { DeleteAppContainerProfile(name.c_str()); }
};

// Node initializes Winsock even for --check and must read its installed provider catalog.
// RegistryRead grants access only where the registry ACL allows this capability.
Local registryRead() {
    PSID *groups = nullptr, *sids = nullptr;
    DWORD groupCount = 0, count = 0;
    require(DeriveCapabilitySidsFromName(L"registryRead", &groups, &groupCount, &sids, &count), "registry");
    for (DWORD i = 0; i < groupCount; ++i) LocalFree(groups[i]);
    LocalFree(groups);
    Local result(count == 1 ? sids[0] : nullptr, LocalFree);
    if (!result) for (DWORD i = 0; i < count; ++i) LocalFree(sids[i]);
    LocalFree(sids);
    require(result != nullptr, "capability");
    return result;
}

struct Attributes {
    vector<BYTE> buffer;
    LPPROC_THREAD_ATTRIBUTE_LIST list;
    Attributes() {
        SIZE_T size = 0;
        InitializeProcThreadAttributeList(nullptr, 4, 0, &size);
        buffer.resize(size);
        list = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(buffer.data());
        require(InitializeProcThreadAttributeList(list, 4, 0, &size), "attributes");
    }
    ~Attributes() { DeleteProcThreadAttributeList(list); }
    template<typename T> void set(DWORD_PTR key, T& value) {
        require(UpdateProcThreadAttribute(list, 0, key, &value, sizeof(value), nullptr, nullptr), "attribute");
    }
};

struct Pipe {
    Handle read{nullptr, CloseHandle}, write{nullptr, CloseHandle};
    Pipe() {
        SECURITY_ATTRIBUTES security{sizeof(security), nullptr, TRUE};
        HANDLE r, w;
        require(CreatePipe(&r, &w, &security, 0), "pipe");
        read.reset(r);
        write.reset(w);
    }
    // The child cannot block the supervisor with an unterminated line or an open grandchild
    // stream. Drain only what is available and reserve one byte to detect an overrun.
    void drain(string& out, size_t& remaining) {
        array<char, 8192> bytes{};
        DWORD available = 0;
        while (remaining && PeekNamedPipe(read.get(), nullptr, 0, nullptr, &available, nullptr) && available) {
            DWORD received = 0;
            auto count = min({static_cast<size_t>(available), bytes.size(), remaining});
            require(ReadFile(read.get(), bytes.data(), static_cast<DWORD>(count), &received, nullptr)
                && received, "output");
            out.append(bytes.data(), received);
            remaining -= received;
        }
    }
};

wstring quote(const wstring& argument) {
    // CreateProcess takes a single string. These are CRT arguments, never shell source.
    wstring out = L"\"";
    size_t slashes = 0;
    for (auto c : argument) {
        if (c == L'\\') { slashes++; continue; }
        out.append(c == L'"' ? 2 * slashes + 1 : slashes, L'\\');
        out += c;
        slashes = 0;
    }
    return out.append(2 * slashes, L'\\') + L"\"";
}

wstring environment(const path& work, const path& tools, const path& executable) {
    wchar_t buffer[MAX_PATH]{};
    auto length = GetWindowsDirectoryW(buffer, MAX_PATH);
    require(length && length < MAX_PATH, "Windows directory");
    wstring system = buffer;
    wstring cwd = work.native();
    wstring bin = executable.parent_path().native();
    auto include = (tools / L"include").native();
    auto lib = (tools / L"lib").native();
    wstring env;
    // CreateProcess requires a sorted double-NUL-terminated block. Neither the verifier's
    // environment nor its communication pipe with the service goes to a listing.
    for (auto& entry : vector<wstring>{
        L"APPDATA=" + cwd, L"CGO_ENABLED=0", L"GOCACHE=" + cwd + L"\\go-cache",
        L"GOENV=off", L"GOPATH=" + cwd + L"\\go-path", L"GOPROXY=off",
        L"GOROOT=" + tools.native() + L"\\go", L"GOSUMDB=off", L"GOTOOLCHAIN=local",
        L"HOME=" + cwd,
        L"INCLUDE=" + include + L"\\vc;" + include + L"\\ucrt;" + include + L"\\shared;" + include + L"\\um",
        L"LIB=" + lib + L"\\vc;" + lib + L"\\ucrt;" + lib + L"\\um",
        L"LOCALAPPDATA=" + cwd,
        L"PATH=" + bin + L";" + tools.native() + L"\\msvc;" + tools.native() + L"\\swift\\bin;" + system + L"\\System32",
        L"SystemRoot=" + system, L"TEMP=" + cwd, L"TMP=" + cwd, L"USERPROFILE=" + cwd,
        L"WINDIR=" + system
    }) env.append(entry).push_back(L'\0');
    return env;
}

struct Limits {
    DWORD timeMs;
    size_t output;
    SIZE_T memory;
    DWORD processes;
    ULONGLONG writes;
};

Handle makeJob(Limits limits) {
    Handle job(CreateJobObjectW(nullptr, nullptr), CloseHandle);
    require(job != nullptr, "job");
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION info{};
    info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE |
        JOB_OBJECT_LIMIT_ACTIVE_PROCESS | JOB_OBJECT_LIMIT_JOB_MEMORY |
        JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION;
    info.BasicLimitInformation.ActiveProcessLimit = limits.processes;
    info.JobMemoryLimit = limits.memory;
    require(SetInformationJobObject(job.get(), JobObjectExtendedLimitInformation, &info, sizeof(info)), "limits");
    return job;
}

void checkToken(HANDLE process, PSID expected) {
    HANDLE raw = nullptr;
    require(OpenProcessToken(process, TOKEN_QUERY | TOKEN_DUPLICATE, &raw), "token");
    Handle token(raw, CloseHandle);
    DWORD size = 0;
    DWORD set = 0;
    require(GetTokenInformation(token.get(), TokenIsAppContainer, &set, sizeof(set), &size) && set, "isolation");
    GetTokenInformation(token.get(), TokenAppContainerSid, nullptr, 0, &size);
    vector<BYTE> info(size);
    require(GetTokenInformation(token.get(), TokenAppContainerSid, info.data(), size, &size), "package");
    require(EqualSid(reinterpret_cast<TOKEN_APPCONTAINER_INFORMATION*>(info.data())->TokenAppContainer, expected), "identity");

    // TokenIsLessPrivilegedAppContainer is not queryable on every Windows 11 build.
    // Verify effective access before resuming. The user has both rights, but this token
    // must have only the package-specific one and not the All Application Packages one.
    HANDLE duplicate = nullptr;
    require(DuplicateToken(token.get(), SecurityIdentification, &duplicate), "check token");
    Handle check(duplicate, CloseHandle);
    auto acl = L"O:SYG:SYD:P(A;;0x3;;;" + userSid() + L")(A;;0x1;;;" + asString(expected) + L")(A;;0x2;;;AC)";
    PSECURITY_DESCRIPTOR descriptor = nullptr;
    require(ConvertStringSecurityDescriptorToSecurityDescriptorW(
        acl.c_str(), SDDL_REVISION_1, &descriptor, nullptr), "check descriptor");
    Local memory(descriptor, LocalFree);
    GENERIC_MAPPING mapping{1, 2, 4, 7};
    for (DWORD right : {1u, 2u}) {
        PRIVILEGE_SET privileges{};
        size = sizeof(privileges);
        DWORD granted = 0;
        BOOL allowed = FALSE;
        require(AccessCheck(descriptor, check.get(), right, &mapping, &privileges, &size, &granted, &allowed),
                "access check");
        require((right == 1) == (allowed != FALSE), "package policy");
    }
}

void emit(const string& bytes) {
    DWORD written = 0;
    require(WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), bytes.data(),
        static_cast<DWORD>(bytes.size()), &written, nullptr) && written == bytes.size(), "result");
}

// LLVM calls GetLongPathNameW on its own executable. Doing this via the profile path
// requires read access to parent folders outside the sandbox. Give the private copy
// of the compiler a temporary, non-drive-letter name in this user's logon session.
// The device is only an alternate name for the tools directory; its ACL is unchanged.
struct ToolPath {
    wstring alias, directory;
    ToolPath(const path& bin, PSID sid)
        : alias(L"Margent.Tools." + asString(sid).substr(14,16) + L"." + to_wstring(GetCurrentProcessId())),
          directory(bin.native()) {
        require(userSid() != L"S-1-5-18", "local session");
        wchar_t existing[256]{};
        require(!QueryDosDeviceW(alias.c_str(), existing, 256) &&
                GetLastError() == ERROR_FILE_NOT_FOUND, "tool path already in use");
        require(DefineDosDeviceW(DDD_NO_BROADCAST_SYSTEM, alias.c_str(), directory.c_str()), "tool path");
    }
    ~ToolPath() {
        DefineDosDeviceW(DDD_NO_BROADCAST_SYSTEM | DDD_REMOVE_DEFINITION | DDD_EXACT_MATCH_ON_REMOVE,
                         alias.c_str(), directory.c_str());
    }
};

void run(PSID sid, const path& root, const path& exe, wstring command, Limits limits) {
    auto work = root / L"work";
    auto tools = root / L"tools";
    auto env = environment(work, tools, exe);
    Handle job = makeJob(limits);
    HANDLE jobHandle = job.get();
    Pipe input, output, errors;
    input.write.reset();
    HANDLE inherited[]{input.read.get(), output.write.get(), errors.write.get()};
    SECURITY_CAPABILITIES capabilities{};
    capabilities.AppContainerSid = sid;
    auto registry = registryRead();
    SID_AND_ATTRIBUTES read{registry.get(), SE_GROUP_ENABLED};
    capabilities.Capabilities = &read;
    capabilities.CapabilityCount = 1;
    DWORD optOut = PROCESS_CREATION_ALL_APPLICATION_PACKAGES_OPT_OUT;
    Attributes attributes;
    attributes.set(PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, capabilities);
    attributes.set(PROC_THREAD_ATTRIBUTE_ALL_APPLICATION_PACKAGES_POLICY, optOut);
    attributes.set(PROC_THREAD_ATTRIBUTE_HANDLE_LIST, inherited);
    // Assign before any child thread runs. Closing this supervisor also kills the whole job.
    attributes.set(PROC_THREAD_ATTRIBUTE_JOB_LIST, jobHandle);
    STARTUPINFOEXW startup{};
    startup.StartupInfo.cb = sizeof(startup);
    startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    startup.StartupInfo.hStdInput = input.read.get();
    startup.StartupInfo.hStdOutput = output.write.get();
    startup.StartupInfo.hStdError = errors.write.get();
    startup.lpAttributeList = attributes.list;
    PROCESS_INFORMATION info{};
    auto flags = CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED | CREATE_NO_WINDOW;
    unique_ptr<ToolPath> toolPath;
    wstring image = exe.native();
    if (exe == tools / L"swift/bin/swift-frontend.exe" ||
        exe == tools / L"llvm/bin/clang.exe" || exe == tools / L"llvm/bin/clang++.exe") {
        toolPath = make_unique<ToolPath>(exe.parent_path(), sid);
        image = L"\\\\.\\" + toolPath->alias + L"\\" + exe.filename().native();
        command.replace(0, quote(exe.native()).length(), quote(image));
    }
    require(CreateProcessW(image.c_str(), command.data(), nullptr, nullptr, TRUE, flags,
        env.data(), work.c_str(), &startup.StartupInfo, &info), "start");
    Handle process(info.hProcess, CloseHandle), thread(info.hThread, CloseHandle);
    output.write.reset();
    errors.write.reset();
    checkToken(process.get(), sid);
    require(ResumeThread(thread.get()) != MAXDWORD, "resume");

    auto start = GetTickCount64();
    size_t remaining = limits.output + 1;
    string out, err, status = "exit";
    DWORD code = 0;
    JOBOBJECT_BASIC_AND_IO_ACCOUNTING_INFORMATION stats{};
    auto sample = [&] {
        require(QueryInformationJobObject(job.get(), JobObjectBasicAndIoAccountingInformation,
            &stats, sizeof(stats), nullptr), "accounting");
    };
    for (;;) {
        output.drain(out, remaining);
        errors.drain(err, remaining);
        sample();
        if (!remaining) { status = "output"; break; }
        if (stats.IoInfo.WriteTransferCount > limits.writes) { status = "writes"; break; }
        if (GetTickCount64() - start >= limits.timeMs) { status = "time"; break; }
        if (!PeekNamedPipe(GetStdHandle(STD_INPUT_HANDLE), nullptr, 0, nullptr, nullptr, nullptr)) {
            status = "aborted";
            break;
        }
        auto wait = WaitForSingleObject(process.get(), 5);
        if (wait == WAIT_TIMEOUT) continue;
        require(wait == WAIT_OBJECT_0 && GetExitCodeProcess(process.get(), &code), "exit");
        break;
    }

    sample();
    DWORD swept = stats.BasicInfo.ActiveProcesses;
    require(TerminateJobObject(job.get(), 1), "terminate");
    auto deadline = GetTickCount64() + 2000;
    for (;;) {
        sample();
        if (!stats.BasicInfo.ActiveProcesses) break;
        require(GetTickCount64() < deadline, "cleanup");
        Sleep(5);
    }
    output.drain(out, remaining);
    errors.drain(err, remaining);
    if (!remaining) status = "output";
    else if (stats.IoInfo.WriteTransferCount > limits.writes) status = "writes";
    if (status == "exit" && code != 0) {
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION finalInfo{};
        require(QueryInformationJobObject(job.get(), JobObjectExtendedLimitInformation,
            &finalInfo, sizeof(finalInfo), nullptr), "peak memory");
        if (finalInfo.PeakJobMemoryUsed >= limits.memory * 99 / 100) status = "memory";
    }
    // Length framing is emitted only by the supervisor. A listing controls neither the
    // result header nor the distinction between its stdout and stderr.
    emit(status + " " + to_string(code) + " " + to_string(swept) + " " + to_string(out.size()) + "\n");
    if (!out.empty()) emit(out);
    if (!err.empty()) emit(err);
}

DWORD bounded(const wchar_t* text, DWORD maximum) {
    wchar_t* end = nullptr;
    auto value = wcstoul(text, &end, 10);
    require(value > 0 && value <= maximum && end && !*end, "limit");
    return value;
}
}

int wmain(int argc, wchar_t** argv) {
    SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32);
    SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX | SEM_NOOPENFILEERRORBOX);
    try {
        require(argc == 3 || argc >= 9, "arguments");
        path root = argv[1];
        require(root.is_absolute() && root.lexically_normal() == root &&
                root.parent_path().filename() == L"margent-verify", "workspace");
        auto user = userSid();
        wstring id = argv[2];
        const bool create = argc == 3 && id == L"--create";
        if (create) {
            auto name = root.filename().wstring();
            auto dash = name.find_first_not_of(L"0123456789");
            require(dash >= 1 && dash <= 10 && name.size() == dash + 7 && name[0] != L'0'
                && name[dash] == L'-' && name.find_first_not_of(L"0123456789abcdef", dash + 1)
                == wstring::npos, "workspace name");
            createFolder(root.parent_path(), user, L"", true);
        }
        checkDirectory(root.parent_path(), user);
        if (create) createFolder(root, user, L"");
        checkDirectory(root, user);
        if (create || (argc == 3 && id == L"--owns")) return 0;
        require(id.size() == 36 && id.find_first_not_of(L"0123456789abcdef-") == wstring::npos, "id");
        PSID raw = nullptr;
        auto hr = DeriveAppContainerSidFromAppContainerName((L"Margent.Verify." + id).c_str(), &raw);
        if (FAILED(hr)) throw Failure{"identity", static_cast<DWORD>(hr)};
        Sid sid(raw, FreeSid);
        if (argc == 3) {
            createWorkspaceFolder(root / L"tools", user, sid.get(), false);
            createWorkspaceFolder(root / L"work", user, sid.get(), true);
            return 0;
        }
        checkDirectory(root / L"tools", user);
        checkDirectory(root / L"work", user);
        Limits limits{bounded(argv[3], 30000), bounded(argv[4], 65536), bounded(argv[5], 1u << 30),
                      bounded(argv[6], 64), bounded(argv[7], 1u << 28)};
        path exe = argv[8];
        require(exe.lexically_normal() == exe && exe.extension() == L".exe" &&
            (exe.native().starts_with((root / L"tools").native() + L"\\") || exe == root / L"work" / L"main.exe"),
            "program");
        wstring command = quote(exe.native());
        for (int i = 9; i < argc; ++i) command += L" " + quote(argv[i]);
        require(GetFileAttributesW(exe.c_str()) != INVALID_FILE_ATTRIBUTES, "executable");
        Profile profile(id);
        run(sid.get(), root, exe, command, limits);
        return 0;
    } catch (const Failure& failure) {
        fprintf(stderr, "%s (%lu)\n", failure.stage, failure.error);
    } catch (...) {
        fputs("supervisor failure\n", stderr);
    }
    return 1;
}
