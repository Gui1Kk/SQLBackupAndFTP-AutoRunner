#define UNICODE
#define _UNICODE

typedef unsigned long DWORD;
typedef int BOOL;
typedef unsigned short WCHAR;
typedef void* HANDLE;
typedef void* HINSTANCE;
typedef const WCHAR* LPCWSTR;
typedef WCHAR* LPWSTR;
typedef void* LPVOID;
typedef long long LONGLONG;
typedef unsigned short WORD;
typedef unsigned char BYTE;
typedef struct _SECURITY_ATTRIBUTES SECURITY_ATTRIBUTES;
#define WINAPI __stdcall
#define INVALID_HANDLE_VALUE ((HANDLE)(LONGLONG)-1)
#define INVALID_FILE_ATTRIBUTES ((DWORD)-1)
#define FILE_ATTRIBUTE_DIRECTORY 0x10
#define FILE_ATTRIBUTE_NORMAL 0x80
#define FILE_ATTRIBUTE_REPARSE_POINT 0x400
#define FILE_APPEND_DATA 0x00000004
#define FILE_SHARE_READ 1
#define FILE_SHARE_WRITE 2
#define OPEN_ALWAYS 4
#define FILE_FLAG_OPEN_REPARSE_POINT 0x00200000
#define ERROR_ALREADY_EXISTS 183
#define CREATE_NO_WINDOW 0x08000000
#define STARTF_USESHOWWINDOW 0x00000001
#define SW_HIDE 0
#define MB_OK 0x00000000
#define MB_ICONERROR 0x00000010
#define WAIT_OBJECT_0 0x00000000
#define WAIT_TIMEOUT 258
#define STD_ERROR_HANDLE ((DWORD)-12)
#define LOAD_LIBRARY_SEARCH_SYSTEM32 0x00000800

__attribute__((used)) void* memset(void* p,int v,unsigned long long n){volatile unsigned char* b=(volatile unsigned char*)p;while(n--)*b++=(unsigned char)v;return p;}
__attribute__((used)) void* memcpy(void* d,const void* s,unsigned long long n){volatile unsigned char* out=(volatile unsigned char*)d;const volatile unsigned char* in=(const volatile unsigned char*)s;while(n--)*out++=*in++;return d;}
typedef struct _STARTUPINFOW{DWORD cb;LPWSTR lpReserved;LPWSTR lpDesktop;LPWSTR lpTitle;DWORD dwX,dwY,dwXSize,dwYSize,dwXCountChars,dwYCountChars,dwFillAttribute,dwFlags;WORD wShowWindow,cbReserved2;BYTE* lpReserved2;HANDLE hStdInput,hStdOutput,hStdError;}STARTUPINFOW;
typedef struct _PROCESS_INFORMATION{HANDLE hProcess,hThread;DWORD dwProcessId,dwThreadId;}PROCESS_INFORMATION;
__declspec(dllimport) BOOL WINAPI SetDefaultDllDirectories(DWORD);
__declspec(dllimport) LPWSTR WINAPI GetCommandLineW(void);
__declspec(dllimport) DWORD WINAPI GetCurrentProcessId(void);
__declspec(dllimport) BOOL WINAPI ProcessIdToSessionId(DWORD,DWORD*);
__declspec(dllimport) DWORD WINAPI GetModuleFileNameW(HINSTANCE,LPWSTR,DWORD);
__declspec(dllimport) DWORD WINAPI GetSystemDirectoryW(LPWSTR,DWORD);
__declspec(dllimport) DWORD WINAPI GetEnvironmentVariableW(LPCWSTR,LPWSTR,DWORD);
__declspec(dllimport) DWORD WINAPI GetFileAttributesW(LPCWSTR);
__declspec(dllimport) BOOL WINAPI CreateDirectoryW(LPCWSTR,SECURITY_ATTRIBUTES*);
__declspec(dllimport) HANDLE WINAPI CreateFileW(LPCWSTR,DWORD,DWORD,SECURITY_ATTRIBUTES*,DWORD,DWORD,HANDLE);
__declspec(dllimport) BOOL WINAPI WriteFile(HANDLE,const void*,DWORD,DWORD*,LPVOID);
__declspec(dllimport) BOOL WINAPI CreateProcessW(LPCWSTR,LPWSTR,SECURITY_ATTRIBUTES*,SECURITY_ATTRIBUTES*,BOOL,DWORD,LPVOID,LPCWSTR,STARTUPINFOW*,PROCESS_INFORMATION*);
__declspec(dllimport) DWORD WINAPI WaitForSingleObject(HANDLE,DWORD);
__declspec(dllimport) BOOL WINAPI GetExitCodeProcess(HANDLE,DWORD*);
__declspec(dllimport) BOOL WINAPI CloseHandle(HANDLE);
__declspec(dllimport) DWORD WINAPI GetLastError(void);
__declspec(dllimport) HANDLE WINAPI GetStdHandle(DWORD);
__declspec(dllimport) void WINAPI ExitProcess(DWORD);
__declspec(dllimport) int WINAPI MessageBoxW(void*,LPCWSTR,LPCWSTR,unsigned int);

static WCHAR g_self[32768],g_dir[32768],g_ps[32768],g_script[32768],g_cmd[32768],g_log[32768],g_probe[32768];
static char g_utf8[8192];
static BOOL g_silent;
static BOOL g_non_interactive;

static unsigned int wlen(const WCHAR*s){unsigned int n=0;while(s&&s[n])n++;return n;}
static int wcopy_s(WCHAR*d,DWORD cap,const WCHAR*s){unsigned int n=wlen(s);if(!d||!s||n>=cap)return 0;for(unsigned int i=0;i<=n;i++)d[i]=s[i];return 1;}
static int wappend_s(WCHAR*d,DWORD cap,const WCHAR*s){unsigned int a=wlen(d),b=wlen(s);if(!d||!s||a>=cap||b>=cap-a)return 0;for(unsigned int i=0;i<=b;i++)d[a+i]=s[i];return 1;}
static WCHAR lower_ascii(WCHAR c){return (c>='A'&&c<='Z')?(WCHAR)(c+32):c;}
static int weqi(const WCHAR*a,const WCHAR*b){unsigned int i=0;if(!a||!b)return 0;while(a[i]&&b[i]){if(lower_ascii(a[i])!=lower_ascii(b[i]))return 0;i++;}return a[i]==0&&b[i]==0;}
static int has_exact_arg(const WCHAR*command,const WCHAR*wanted){
    WCHAR token[256];unsigned int t=0;int quoted=0,first=1,overflow=0;const WCHAR*p=command;
    while(p&&*p){
        while(*p==' '||*p=='\t')p++;
        if(!*p)break;
        t=0;quoted=0;overflow=0;
        while(*p){
            if(*p=='\\'){
                unsigned int bs=0;
                while(p[bs]=='\\')bs++;
                if(p[bs]=='\"'){
                    for(unsigned int k=0;k<bs/2;k++){if(t+1<256)token[t++]='\\';else overflow=1;}
                    p+=bs;
                    if(bs%2){if(t+1<256)token[t++]='\"';else overflow=1;p++;}
                    else if(quoted&&p[1]=='\"'){if(t+1<256)token[t++]='\"';else overflow=1;p+=2;}
                    else{quoted=!quoted;p++;}
                    continue;
                }
                for(unsigned int k=0;k<bs;k++){if(t+1<256)token[t++]='\\';else overflow=1;}
                p+=bs;continue;
            }
            if(*p=='\"'){
                if(quoted&&p[1]=='\"'){if(t+1<256)token[t++]='\"';else overflow=1;p+=2;continue;}
                quoted=!quoted;p++;continue;
            }
            if(!quoted&&(*p==' '||*p=='\t'))break;
            if(t+1<256)token[t++]=*p;else overflow=1;
            p++;
        }
        token[t]=0;
        if(!first&&!overflow&&weqi(token,wanted))return 1;
        first=0;
        while(*p==' '||*p=='\t')p++;
    }
    return 0;
}
static int last_slash(const WCHAR*s){int i=(int)wlen(s)-1;for(;i>=0;i--)if(s[i]=='\\'||s[i]=='/')return i;return -1;}
static int exists_file(const WCHAR*p){DWORD a=GetFileAttributesW(p);return a!=INVALID_FILE_ATTRIBUTES&&!(a&FILE_ATTRIBUTE_DIRECTORY)&&!(a&FILE_ATTRIBUTE_REPARSE_POINT);}

static int ensure_dir_no_reparse(const WCHAR*path){
    DWORD attrs=GetFileAttributesW(path);
    if(attrs==INVALID_FILE_ATTRIBUTES){
        if(!CreateDirectoryW(path,0)&&GetLastError()!=ERROR_ALREADY_EXISTS)return 0;
        attrs=GetFileAttributesW(path);
    }
    return attrs!=INVALID_FILE_ATTRIBUTES&&(attrs&FILE_ATTRIBUTE_DIRECTORY)&&!(attrs&FILE_ATTRIBUTE_REPARSE_POINT);
}

static int has_ancestor_reparse(const WCHAR*path){
    unsigned int n=wlen(path);
    if(n<3||path[1]!=':'||path[2]!='\\')return 1;
    if(!wcopy_s(g_probe,32768,path))return 1;
    for(unsigned int i=3;i<=n;i++){
        if(g_probe[i]=='\\'||g_probe[i]==0){
            WCHAR saved=g_probe[i];g_probe[i]=0;
            DWORD a=GetFileAttributesW(g_probe);
            g_probe[i]=saved;
            if(a==INVALID_FILE_ATTRIBUTES||!(a&FILE_ATTRIBUTE_DIRECTORY)||(a&FILE_ATTRIBUTE_REPARSE_POINT))return 1;
        }
    }
    return 0;
}

static DWORD append_utf8(char*out,DWORD cap,DWORD pos,const WCHAR*ws){
    if(!ws)return pos;
    for(unsigned int i=0;ws[i];i++){
        unsigned int ch=ws[i];
        if(ch<0x80){if(pos+1<cap)out[pos++]=(char)ch;}
        else if(ch<0x800){if(pos+2<cap){out[pos++]=(char)(0xC0|(ch>>6));out[pos++]=(char)(0x80|(ch&0x3F));}}
        else{if(pos+3<cap){out[pos++]=(char)(0xE0|(ch>>12));out[pos++]=(char)(0x80|((ch>>6)&0x3F));out[pos++]=(char)(0x80|(ch&0x3F));}}
    }
    return pos;
}

static DWORD append_ascii(char*out,DWORD cap,DWORD pos,const char*s){
    for(unsigned int i=0;s&&s[i];i++){if(pos+1<cap)out[pos++]=s[i];}
    return pos;
}

static DWORD append_uint(char*out,DWORD cap,DWORD pos,DWORD val){
    char digits[16];int k=0;
    if(val==0){if(pos+1<cap)out[pos++]='0';return pos;}
    while(val>0&&k<16){digits[k++]=(char)('0'+(val%10));val/=10;}
    while(k-->0){if(pos+1<cap)out[pos++]=digits[k];}
    return pos;
}

static void log_failure(DWORD code,DWORD err,LPCWSTR message){
    DWORD pos=0;
    pos=append_ascii(g_utf8,sizeof(g_utf8),pos,"[launcher-bootstrap] code=");
    pos=append_uint(g_utf8,sizeof(g_utf8),pos,code);
    pos=append_ascii(g_utf8,sizeof(g_utf8),pos," win32=");
    pos=append_uint(g_utf8,sizeof(g_utf8),pos,err);
    pos=append_ascii(g_utf8,sizeof(g_utf8),pos," message=");
    pos=append_utf8(g_utf8,sizeof(g_utf8),pos,message?message:L"");
    pos=append_ascii(g_utf8,sizeof(g_utf8),pos,"\r\n");

    HANDLE hErr=GetStdHandle(STD_ERROR_HANDLE);
    if(hErr&&hErr!=INVALID_HANDLE_VALUE){
        DWORD written=0;
        WriteFile(hErr,g_utf8,pos,&written,0);
    }
    DWORD tLen=GetEnvironmentVariableW(L"TEMP",g_log,32767);
    if(tLen>0&&tLen<32767&&!has_ancestor_reparse(g_log)){
        if(wappend_s(g_log,32768,L"\\SQLBackupAndFTPAuto")&&ensure_dir_no_reparse(g_log)&&wappend_s(g_log,32768,L"\\launcher-bootstrap.log")){
            DWORD la=GetFileAttributesW(g_log);
            if(la==INVALID_FILE_ATTRIBUTES||!(la&FILE_ATTRIBUTE_REPARSE_POINT)){
                HANDLE hf=CreateFileW(g_log,FILE_APPEND_DATA,FILE_SHARE_READ|FILE_SHARE_WRITE,0,OPEN_ALWAYS,FILE_ATTRIBUTE_NORMAL|FILE_FLAG_OPEN_REPARSE_POINT,0);
                if(hf!=INVALID_HANDLE_VALUE){DWORD written=0;WriteFile(hf,g_utf8,pos,&written,0);CloseHandle(hf);}
            }
        }
    }
}

static void fail(DWORD code,LPCWSTR message){
    DWORD err=GetLastError();
    log_failure(code,err,message);
    if(message&&!g_non_interactive)MessageBoxW(0,message,L"SQLBackupAndFTP AutoRunner",MB_OK|MB_ICONERROR);
    ExitProcess(code);
}

void mainCRTStartup(void){
    if(!SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32))ExitProcess(16);
    LPWSTR cmdLine=GetCommandLineW();
    g_silent=has_exact_arg(cmdLine,L"/silent");
    DWORD sessionId=1;
    g_non_interactive=g_silent||(ProcessIdToSessionId(GetCurrentProcessId(),&sessionId)&&sessionId==0);

    DWORD selfLen=GetModuleFileNameW(0,g_self,32767);
    if(!selfLen||selfLen>=32767)fail(10,L"Não foi possível determinar a pasta do AutoRunner.");
    if(!wcopy_s(g_dir,32768,g_self))fail(11,L"Não foi possível determinar a pasta do AutoRunner.");
    int slash=last_slash(g_dir);
    if(slash<0)fail(11,L"Não foi possível determinar a pasta do AutoRunner.");
    if(slash==2&&g_dir[1]==L':')g_dir[slash+1]=0;
    else g_dir[slash]=0;

    DWORD systemLen=GetSystemDirectoryW(g_ps,32767);
    if(!systemLen||systemLen>=32767||!wappend_s(g_ps,32768,L"\\WindowsPowerShell\\v1.0\\powershell.exe"))fail(12,L"Não foi possível localizar o Windows PowerShell.");
    if(!wcopy_s(g_script,32768,g_dir))fail(13,L"O caminho da aplicação é longo demais para iniciar com segurança.");
    unsigned int dirLen=wlen(g_script);
    if(dirLen==0||(g_script[dirLen-1]!=L'\\'&&!wappend_s(g_script,32768,L"\\")))fail(13,L"O caminho da aplicação é longo demais para iniciar com segurança.");
    if(!wappend_s(g_script,32768,L"scripts\\Manager.ps1"))fail(13,L"O caminho da aplicação é longo demais para iniciar com segurança.");
    if(!exists_file(g_ps)||!exists_file(g_script))fail(13,L"Arquivos da aplicação não foram encontrados. Use Reparar no instalador.");
    if(!wappend_s(g_cmd,32768,L"\"")||!wappend_s(g_cmd,32768,g_ps)||!wappend_s(g_cmd,32768,L"\" -NoLogo -NoProfile -STA -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File \"")||!wappend_s(g_cmd,32768,g_script)||!wappend_s(g_cmd,32768,L"\""))fail(15,L"O caminho da aplicação é longo demais para iniciar com segurança.");

    STARTUPINFOW si={0};PROCESS_INFORMATION pi={0};si.cb=sizeof(si);si.dwFlags=STARTF_USESHOWWINDOW;si.wShowWindow=SW_HIDE;
    if(!CreateProcessW(g_ps,g_cmd,0,0,0,CREATE_NO_WINDOW,0,g_dir,&si,&pi))fail(14,L"Não foi possível iniciar o Windows PowerShell 5.1. Consulte %TEMP%\\SQLBackupAndFTPAuto.");
    CloseHandle(pi.hThread);
    DWORD wait=WaitForSingleObject(pi.hProcess,1800);
    if(wait==WAIT_OBJECT_0){
        DWORD code=1;
        if(!GetExitCodeProcess(pi.hProcess,&code))code=1;
        CloseHandle(pi.hProcess);
        if(code!=0)fail(code,L"A interface encerrou durante a inicialização. Consulte manager-startup.log em %TEMP%\\SQLBackupAndFTPAuto.");
        ExitProcess(0);
    }
    if(wait==WAIT_TIMEOUT){
        CloseHandle(pi.hProcess);
        ExitProcess(0);
    }
    CloseHandle(pi.hProcess);
    fail(14,L"Falha ao aguardar a inicialização do AutoRunner.");
}
