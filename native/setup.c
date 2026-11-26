#define UNICODE
#define _UNICODE

typedef unsigned long DWORD;
typedef int BOOL;
typedef unsigned short WCHAR;
typedef void* HANDLE;
typedef void* HINSTANCE;
typedef void* HKEY;
typedef const WCHAR* LPCWSTR;
typedef WCHAR* LPWSTR;
typedef void* LPVOID;
typedef long LONG;
typedef long LSTATUS;
typedef long long LONGLONG;
typedef unsigned long long ULONGLONG;
typedef long NTSTATUS;
typedef unsigned short WORD;
typedef unsigned char BYTE;
#define WINAPI __stdcall
#define INVALID_HANDLE_VALUE ((HANDLE)(LONGLONG)-1)
#define GENERIC_READ 0x80000000
#define GENERIC_WRITE 0x40000000
#define FILE_APPEND_DATA 0x00000004
#define FILE_SHARE_READ 1
#define FILE_SHARE_WRITE 2
#define FILE_SHARE_DELETE 4
#define CREATE_NEW 1
#define OPEN_EXISTING 3
#define OPEN_ALWAYS 4
#define FILE_ATTRIBUTE_READONLY 0x01
#define FILE_ATTRIBUTE_DIRECTORY 0x10
#define FILE_ATTRIBUTE_NORMAL 0x80
#define FILE_ATTRIBUTE_REPARSE_POINT 0x400
#define FILE_FLAG_OPEN_REPARSE_POINT 0x00200000
#define INVALID_FILE_ATTRIBUTES ((DWORD)-1)
#define FILE_BEGIN 0
#define CREATE_NO_WINDOW 0x08000000
#define STARTF_USESHOWWINDOW 1
#define SW_HIDE 0
#define INFINITE 0xFFFFFFFF
#define MB_OK 0
#define MB_ICONERROR 0x10
#define SDDL_REVISION_1 1
#define BCRYPT_USE_SYSTEM_PREFERRED_RNG 0x00000002
#define LOAD_LIBRARY_SEARCH_SYSTEM32 0x00000800
#define HKEY_LOCAL_MACHINE ((HKEY)(LONGLONG)(int)0x80000002)
#define RRF_RT_REG_SZ 0x00000002
#define RRF_SUBKEY_WOW6464KEY 0x00010000
#define ERROR_ACCESS_DENIED 5
#define ERROR_ALREADY_EXISTS 183
#define STD_ERROR_HANDLE ((DWORD)-12)
#define LMEM_FIXED 0x0000

typedef struct _SECURITY_ATTRIBUTES {
    DWORD nLength;
    LPVOID lpSecurityDescriptor;
    BOOL bInheritHandle;
} SECURITY_ATTRIBUTES;

__attribute__((used)) void* memset(void* p,int v,unsigned long long n){volatile unsigned char* b=(volatile unsigned char*)p;while(n--)*b++=(unsigned char)v;return p;}
__attribute__((used)) void* memcpy(void* d,const void* s,unsigned long long n){volatile unsigned char* out=(volatile unsigned char*)d;const volatile unsigned char* in=(const volatile unsigned char*)s;while(n--)*out++=*in++;return d;}

typedef struct _LARGE_INTEGER{LONGLONG QuadPart;}LARGE_INTEGER;
typedef struct _FILETIME{DWORD dwLowDateTime,dwHighDateTime;}FILETIME;
typedef struct _WIN32_FIND_DATAW{DWORD dwFileAttributes;FILETIME ftCreationTime,ftLastAccessTime,ftLastWriteTime;DWORD nFileSizeHigh,nFileSizeLow,dwReserved0,dwReserved1;WCHAR cFileName[260];WCHAR cAlternateFileName[14];}WIN32_FIND_DATAW;
typedef struct _STARTUPINFOW{DWORD cb;LPWSTR lpReserved;LPWSTR lpDesktop;LPWSTR lpTitle;DWORD dwX,dwY,dwXSize,dwYSize,dwXCountChars,dwYCountChars,dwFillAttribute,dwFlags;WORD wShowWindow,cbReserved2;BYTE* lpReserved2;HANDLE hStdInput,hStdOutput,hStdError;}STARTUPINFOW;
typedef struct _PROCESS_INFORMATION{HANDLE hProcess,hThread;DWORD dwProcessId,dwThreadId;}PROCESS_INFORMATION;
typedef NTSTATUS (WINAPI *PFN_BCryptGenRandom)(HANDLE,BYTE*,DWORD,DWORD);

__declspec(dllimport) BOOL WINAPI SetDefaultDllDirectories(DWORD);
__declspec(dllimport) HINSTANCE WINAPI LoadLibraryExW(LPCWSTR,HANDLE,DWORD);
__declspec(dllimport) void* WINAPI GetProcAddress(HINSTANCE,const char*);
__declspec(dllimport) BOOL WINAPI FreeLibrary(HINSTANCE);
__declspec(dllimport) LSTATUS WINAPI RegGetValueW(HKEY,LPCWSTR,LPCWSTR,DWORD,DWORD*,LPVOID,DWORD*);
__declspec(dllimport) DWORD WINAPI GetModuleFileNameW(HINSTANCE,LPWSTR,DWORD);
__declspec(dllimport) DWORD WINAPI GetSystemDirectoryW(LPWSTR,DWORD);
__declspec(dllimport) DWORD WINAPI GetEnvironmentVariableW(LPCWSTR,LPWSTR,DWORD);
__declspec(dllimport) DWORD WINAPI GetFileAttributesW(LPCWSTR);
__declspec(dllimport) BOOL WINAPI SetFileAttributesW(LPCWSTR,DWORD);
__declspec(dllimport) BOOL WINAPI CreateDirectoryW(LPCWSTR,SECURITY_ATTRIBUTES*);
__declspec(dllimport) BOOL WINAPI RemoveDirectoryW(LPCWSTR);
__declspec(dllimport) BOOL WINAPI DeleteFileW(LPCWSTR);
__declspec(dllimport) HANDLE WINAPI CreateFileW(LPCWSTR,DWORD,DWORD,SECURITY_ATTRIBUTES*,DWORD,DWORD,HANDLE);
__declspec(dllimport) BOOL WINAPI GetFileSizeEx(HANDLE,LARGE_INTEGER*);
__declspec(dllimport) BOOL WINAPI SetFilePointerEx(HANDLE,LARGE_INTEGER,LARGE_INTEGER*,DWORD);
__declspec(dllimport) BOOL WINAPI ReadFile(HANDLE,LPVOID,DWORD,DWORD*,LPVOID);
__declspec(dllimport) BOOL WINAPI WriteFile(HANDLE,const void*,DWORD,DWORD*,LPVOID);
__declspec(dllimport) BOOL WINAPI CloseHandle(HANDLE);
__declspec(dllimport) HANDLE WINAPI FindFirstFileW(LPCWSTR,WIN32_FIND_DATAW*);
__declspec(dllimport) BOOL WINAPI FindNextFileW(HANDLE,WIN32_FIND_DATAW*);
__declspec(dllimport) BOOL WINAPI FindClose(HANDLE);
__declspec(dllimport) BOOL WINAPI CreateProcessW(LPCWSTR,LPWSTR,SECURITY_ATTRIBUTES*,SECURITY_ATTRIBUTES*,BOOL,DWORD,LPVOID,LPCWSTR,STARTUPINFOW*,PROCESS_INFORMATION*);
__declspec(dllimport) DWORD WINAPI WaitForSingleObject(HANDLE,DWORD);
__declspec(dllimport) BOOL WINAPI GetExitCodeProcess(HANDLE,DWORD*);
__declspec(dllimport) BOOL WINAPI SetEnvironmentVariableW(LPCWSTR,LPCWSTR);
__declspec(dllimport) LPWSTR WINAPI GetCommandLineW(void);
__declspec(dllimport) HANDLE WINAPI LocalAlloc(DWORD,unsigned long long);
__declspec(dllimport) HANDLE WINAPI LocalFree(HANDLE);
__declspec(dllimport) DWORD WINAPI GetLastError(void);
__declspec(dllimport) HANDLE WINAPI GetStdHandle(DWORD);
__declspec(dllimport) void WINAPI ExitProcess(DWORD);
__declspec(dllimport) int WINAPI MessageBoxW(void*,LPCWSTR,LPCWSTR,unsigned int);
__declspec(dllimport) BOOL WINAPI ConvertStringSecurityDescriptorToSecurityDescriptorW(LPCWSTR,DWORD,LPVOID*,DWORD*);

static WCHAR g_self[32768],g_temp[32768],g_dir[32768],g_zip[32768],g_sys[32768],g_ps[32768],g_psmod[32768],g_cmd[32768],g_log[32768],g_probe[32768];
static BYTE g_buffer[65536];
static char g_utf8[8192];
static BOOL g_silent;
static BOOL g_owns_temp;

static unsigned int wlen(const WCHAR*s){unsigned int n=0;while(s&&s[n])n++;return n;}
static int wcopy_s(WCHAR*d,DWORD cap,const WCHAR*s){unsigned int n=wlen(s);if(!d||!s||n>=cap)return 0;for(unsigned int i=0;i<=n;i++)d[i]=s[i];return 1;}
static int wappend_s(WCHAR*d,DWORD cap,const WCHAR*s){unsigned int a=wlen(d),b=wlen(s);if(!d||!s||a>=cap||b>=cap-a)return 0;for(unsigned int i=0;i<=b;i++)d[a+i]=s[i];return 1;}
static WCHAR lower_ascii(WCHAR c){return (c>='A'&&c<='Z')?(WCHAR)(c+32):c;}
static int is_ascii_alpha(WCHAR c){return (c>='A'&&c<='Z')||(c>='a'&&c<='z');}
static int weqi(const WCHAR*a,const WCHAR*b){unsigned int i=0;if(!a||!b)return 0;while(a[i]&&b[i]){if(lower_ascii(a[i])!=lower_ascii(b[i]))return 0;i++;}return a[i]==0&&b[i]==0;}
static WORD read_u16(const BYTE*p){return (WORD)((WORD)p[0]|((WORD)p[1]<<8));}
static DWORD read_u32(const BYTE*p){return (DWORD)p[0]|((DWORD)p[1]<<8)|((DWORD)p[2]<<16)|((DWORD)p[3]<<24);}
static ULONGLONG read_u64(const BYTE*p){ULONGLONG v=0;for(int i=0;i<8;i++)v|=((ULONGLONG)p[i])<<(8*i);return v;}

/* The setup accepts only exact slash switches. Substring matching made a path such as
   C:\packages\uninstall\setup.exe accidentally select uninstall mode. */
static int has_exact_arg(const WCHAR*command,const WCHAR*wanted){
    WCHAR token[128];unsigned int t=0;int quoted=0,first=1,overflow=0;const WCHAR*p=command;
    while(p&&*p){
        while(*p==' '||*p=='\t')p++;
        if(!*p)break;
        t=0;quoted=0;overflow=0;
        while(*p){
            if(*p=='\\'){
                unsigned int bs=0;
                while(p[bs]=='\\')bs++;
                if(p[bs]=='\"'){
                    for(unsigned int k=0;k<bs/2;k++){if(t+1<128)token[t++]='\\';else overflow=1;}
                    p+=bs;
                    if(bs%2){if(t+1<128)token[t++]='\"';else overflow=1;p++;}
                    else if(quoted&&p[1]=='\"'){if(t+1<128)token[t++]='\"';else overflow=1;p+=2;}
                    else{quoted=!quoted;p++;}
                    continue;
                }
                for(unsigned int k=0;k<bs;k++){if(t+1<128)token[t++]='\\';else overflow=1;}
                p+=bs;continue;
            }
            if(*p=='\"'){
                if(quoted&&p[1]=='\"'){if(t+1<128)token[t++]='\"';else overflow=1;p+=2;continue;}
                quoted=!quoted;p++;continue;
            }
            if(!quoted&&(*p==' '||*p=='\t'))break;
            if(t+1<128)token[t++]=*p;else overflow=1;
            p++;
        }
        token[t]=0;
        if(!first&&!overflow&&weqi(token,wanted))return 1;
        first=0;
        while(*p==' '||*p=='\t')p++;
    }
    return 0;
}
static int bytes_equal(const BYTE*a,const BYTE*b,int n){for(int i=0;i<n;i++)if(a[i]!=b[i])return 0;return 1;}
static int append_hex_s(WCHAR*d,DWORD cap,const BYTE*b,DWORD n){static const WCHAR h[]=L"0123456789abcdef";unsigned int a=wlen(d);if(!d||!b||a>=cap||n>(cap-a-1)/2)return 0;d+=a;for(DWORD i=0;i<n;i++){*d++=h[(b[i]>>4)&15];*d++=h[b[i]&15];}*d=0;return 1;}

static void remove_tree_nofollow(const WCHAR*path,int depth){
    if(!path||!path[0]||depth>32)return;
    DWORD attrs=GetFileAttributesW(path);
    if(attrs==INVALID_FILE_ATTRIBUTES)return;
    if(attrs&FILE_ATTRIBUTE_REPARSE_POINT){
        if(attrs&FILE_ATTRIBUTE_DIRECTORY)RemoveDirectoryW(path);
        else DeleteFileW(path);
        return;
    }
    if(!(attrs&FILE_ATTRIBUTE_DIRECTORY)){
        if(attrs&FILE_ATTRIBUTE_READONLY)SetFileAttributesW(path,FILE_ATTRIBUTE_NORMAL);
        DeleteFileW(path);
        return;
    }
    WCHAR*buf=(WCHAR*)LocalAlloc(LMEM_FIXED,32768*sizeof(WCHAR));
    if(!buf)return;
    if(wcopy_s(buf,32768,path)&&wappend_s(buf,32768,L"\\*")){
        WIN32_FIND_DATAW fd;
        HANDLE hFind=FindFirstFileW(buf,&fd);
        if(hFind!=INVALID_HANDLE_VALUE){
            do{
                if(weqi(fd.cFileName,L".")||weqi(fd.cFileName,L".."))continue;
                if(!wcopy_s(buf,32768,path)||!wappend_s(buf,32768,L"\\")||!wappend_s(buf,32768,fd.cFileName))continue;
                if(fd.dwFileAttributes&FILE_ATTRIBUTE_REPARSE_POINT){
                    if(fd.dwFileAttributes&FILE_ATTRIBUTE_DIRECTORY)RemoveDirectoryW(buf);
                    else DeleteFileW(buf);
                }else if(fd.dwFileAttributes&FILE_ATTRIBUTE_DIRECTORY){
                    remove_tree_nofollow(buf,depth+1);
                }else{
                    if(fd.dwFileAttributes&FILE_ATTRIBUTE_READONLY)SetFileAttributesW(buf,FILE_ATTRIBUTE_NORMAL);
                    DeleteFileW(buf);
                }
            }while(FindNextFileW(hFind,&fd));
            FindClose(hFind);
        }
    }
    LocalFree(buf);
    RemoveDirectoryW(path);
}

static void cleanup_temp(void){
    if(g_owns_temp){
        if(g_zip[0])DeleteFileW(g_zip);
        if(g_dir[0]&&!RemoveDirectoryW(g_dir))remove_tree_nofollow(g_dir,0);
    }
}

static int ensure_dir_no_reparse(const WCHAR*path){
    DWORD attrs=GetFileAttributesW(path);
    if(attrs==INVALID_FILE_ATTRIBUTES){
        if(!CreateDirectoryW(path,0)&&GetLastError()!=ERROR_ALREADY_EXISTS)return 0;
        attrs=GetFileAttributesW(path);
    }
    return attrs!=INVALID_FILE_ATTRIBUTES&&(attrs&FILE_ATTRIBUTE_DIRECTORY)&&!(attrs&FILE_ATTRIBUTE_REPARSE_POINT);
}

static int has_ancestor_reparse_or_not_dir(const WCHAR*path){
    unsigned int n=wlen(path);
    if(n<3||!is_ascii_alpha(path[0])||path[1]!=L':'||path[2]!=L'\\')return 1;
    if(!wcopy_s(g_probe,32768,path))return 1;
    while(n>3&&g_probe[n-1]==L'\\')g_probe[--n]=0;
    for(unsigned int i=3;i<=n;i++){
        if(g_probe[i]==L'\\'||g_probe[i]==0){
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

static void write_silent_diagnostic(DWORD code,DWORD err,LPCWSTR message){
    DWORD pos=0;
    pos=append_ascii(g_utf8,sizeof(g_utf8),pos,"[setup-bootstrap] code=");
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

    DWORD pdLen=GetEnvironmentVariableW(L"ProgramData",g_log,32767);
    if(pdLen>0&&pdLen<32767&&!has_ancestor_reparse_or_not_dir(g_log)){
        if(wappend_s(g_log,32768,L"\\SQLBackupAndFTPAuto")&&ensure_dir_no_reparse(g_log)&&wappend_s(g_log,32768,L"\\logs")&&ensure_dir_no_reparse(g_log)&&wappend_s(g_log,32768,L"\\setup-bootstrap.log")){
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
    cleanup_temp();
    if(g_silent)write_silent_diagnostic(code,err,message);
    else if(message)MessageBoxW(0,message,L"AutoRunner Setup",MB_OK|MB_ICONERROR);
    ExitProcess(code);
}

static void append_cmd(LPCWSTR value){if(!wappend_s(g_cmd,32768,value))fail(29,L"O comando interno do instalador excedeu o limite seguro do Windows.");}

static void set_env_or_fail(LPCWSTR name,LPCWSTR value){
    if(!SetEnvironmentVariableW(name,value))fail(28,L"Não foi possível preparar o ambiente seguro do instalador.");
}

static int read_exact_at(HANDLE h,LONGLONG offset,void*dst,DWORD len){
    LARGE_INTEGER pos;pos.QuadPart=offset;
    if(!SetFilePointerEx(h,pos,0,FILE_BEGIN))return 0;
    DWORD got=0;
    if(!ReadFile(h,dst,len,&got,0)||got!=len)return 0;
    return 1;
}

void mainCRTStartup(void){
    if(!SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32))ExitProcess(28);
    WCHAR* self=g_self;WCHAR* temp=g_temp;WCHAR* dir=g_dir;WCHAR* zip=g_zip;WCHAR* sys=g_sys;WCHAR* ps=g_ps;WCHAR* psmod=g_psmod;WCHAR* cmd=g_cmd;
    LPWSTR original=GetCommandLineW();
    g_silent=has_exact_arg(original,L"/silent");

    DWORD selfLen=GetModuleFileNameW(0,self,32767);
    if(!selfLen||selfLen>=32767)fail(20,L"Falha ao preparar o instalador.");
    DWORD systemLen=GetSystemDirectoryW(sys,32767);
    if(!systemLen||systemLen>=32767)fail(27,L"Não foi possível localizar o Windows PowerShell.");
    if(!wcopy_s(ps,32768,sys)||!wappend_s(ps,32768,L"\\WindowsPowerShell\\v1.0\\powershell.exe"))fail(27,L"Não foi possível localizar o Windows PowerShell.");
    if(!wcopy_s(psmod,32768,sys)||!wappend_s(psmod,32768,L"\\WindowsPowerShell\\v1.0\\Modules"))fail(27,L"Não foi possível localizar o Windows PowerShell.");

    WCHAR sysDrive[16]={0};
    DWORD sdLen=GetEnvironmentVariableW(L"SystemDrive",sysDrive,16);
    if(sdLen!=2||!is_ascii_alpha(sysDrive[0])||sysDrive[1]!=L':'){
        if(!is_ascii_alpha(sys[0])||sys[1]!=L':')fail(28,L"Não foi possível validar a unidade do sistema.");
        sysDrive[0]=sys[0];sysDrive[1]=L':';sysDrive[2]=0;
    }

    DWORD cb=(DWORD)sizeof(g_temp);
    LSTATUS regStatus=RegGetValueW(HKEY_LOCAL_MACHINE,L"SOFTWARE\\Microsoft\\Windows\\CurrentVersion",L"ProgramFilesDir",RRF_RT_REG_SZ|RRF_SUBKEY_WOW6464KEY,0,temp,&cb);
    if(regStatus!=0||wlen(temp)==0){
        if(!wcopy_s(temp,32768,sysDrive)||!wappend_s(temp,32768,L"\\Program Files"))fail(20,L"Falha ao preparar o instalador.");
    }
    unsigned int tempLen=wlen(temp);
    while(tempLen>3&&temp[tempLen-1]==L'\\')temp[--tempLen]=0;
    if(tempLen<4||lower_ascii(temp[0])!=lower_ascii(sysDrive[0])||temp[1]!=L':'||temp[2]!=L'\\'){
        fail(28,L"A pasta Program Files precisa residir na unidade do sistema.");
    }
    if(has_ancestor_reparse_or_not_dir(temp)){
        fail(28,L"A pasta Program Files não passou na validação de segurança.");
    }

    LPVOID securityDescriptor=0;
    if(!ConvertStringSecurityDescriptorToSecurityDescriptorW(L"D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)",SDDL_REVISION_1,&securityDescriptor,0)){
        fail(28,L"Não foi possível criar a ACL privada do instalador.");
    }
    SECURITY_ATTRIBUTES securityAttributes={sizeof(SECURITY_ATTRIBUTES),securityDescriptor,0};

    HINSTANCE hBcrypt=LoadLibraryExW(L"bcrypt.dll",0,LOAD_LIBRARY_SEARCH_SYSTEM32);
    if(!hBcrypt){LocalFree(securityDescriptor);fail(28,L"Não foi possível carregar bcrypt.dll do sistema.");}
    union{void* ptr;PFN_BCryptGenRandom fn;}bcryptProc;
    bcryptProc.ptr=GetProcAddress(hBcrypt,"BCryptGenRandom");
    if(!bcryptProc.fn){FreeLibrary(hBcrypt);LocalFree(securityDescriptor);fail(28,L"Não foi possível resolver BCryptGenRandom.");}

    BOOL created=0;
    for(DWORD attempt=0;attempt<32&&!created;attempt++){
        BYTE randomBytes[16];
        (void)attempt;
        if(bcryptProc.fn(0,randomBytes,sizeof(randomBytes),BCRYPT_USE_SYSTEM_PREFERRED_RNG)<0){
            FreeLibrary(hBcrypt);LocalFree(securityDescriptor);
            fail(28,L"O gerador criptográfico do Windows falhou; a instalação foi cancelada com segurança.");
        }
        /* The elevated bootstrap extracts directly under Program Files, whose parent
           ACL is not writable by the filtered interactive token. A private DACL on
           the random child then closes the replace/rename window that exists when
           an elevated payload is staged below the user's TEMP directory. */
        if(!wcopy_s(dir,32768,temp)||!wappend_s(dir,32768,L"\\.AlphaAutoRunnerSetup-")||!append_hex_s(dir,32768,randomBytes,sizeof(randomBytes))){
            FreeLibrary(hBcrypt);LocalFree(securityDescriptor);
            fail(28,L"O caminho temporário é longo demais para uso seguro.");
        }
        created=CreateDirectoryW(dir,&securityAttributes);
        if(!created){
            DWORD err=GetLastError();
            if(err==ERROR_ACCESS_DENIED){
                FreeLibrary(hBcrypt);LocalFree(securityDescriptor);
                fail(28,L"Acesso negado ao criar a pasta temporária privada do instalador.");
            }
            if(err!=ERROR_ALREADY_EXISTS)break;
        }
    }
    FreeLibrary(hBcrypt);
    if(!created){LocalFree(securityDescriptor);fail(28,L"Não foi possível criar a pasta temporária privada do instalador.");}
    g_owns_temp=1;
    {
        DWORD dirAttrs=GetFileAttributesW(dir);
        if(dirAttrs==INVALID_FILE_ATTRIBUTES||!(dirAttrs&FILE_ATTRIBUTE_DIRECTORY)||(dirAttrs&FILE_ATTRIBUTE_REPARSE_POINT)){
            LocalFree(securityDescriptor);fail(28,L"A pasta temporária do instalador falhou na validação de segurança.");
        }
    }
    if(!wcopy_s(zip,32768,dir)||!wappend_s(zip,32768,L"\\payload.zip")){LocalFree(securityDescriptor);fail(28,L"O caminho temporário do pacote é longo demais.");}

    HANDLE in=CreateFileW(self,GENERIC_READ,FILE_SHARE_READ|FILE_SHARE_DELETE,0,OPEN_EXISTING,FILE_ATTRIBUTE_NORMAL,0);
    if(in==INVALID_HANDLE_VALUE){LocalFree(securityDescriptor);fail(21,L"Não foi possível abrir o instalador para leitura.");}
    LARGE_INTEGER total={0};
    if(!GetFileSizeEx(in,&total)||total.QuadPart<264){CloseHandle(in);LocalFree(securityDescriptor);fail(22,L"Instalador truncado ou inválido.");}

    BYTE dosHdr[64];
    if(!read_exact_at(in,0,dosHdr,64)||dosHdr[0]!='M'||dosHdr[1]!='Z'){CloseHandle(in);LocalFree(securityDescriptor);fail(23,L"Cabeçalho PE inválido no instalador.");}
    DWORD lfanew=read_u32(dosHdr+0x3C);
    if(lfanew<64||(LONGLONG)lfanew+264>total.QuadPart){CloseHandle(in);LocalFree(securityDescriptor);fail(23,L"Cabeçalho PE inválido no instalador.");}
    BYTE ntHdr[264];
    if(!read_exact_at(in,(LONGLONG)lfanew,ntHdr,264)||ntHdr[0]!='P'||ntHdr[1]!='E'||ntHdr[2]!=0||ntHdr[3]!=0){
        CloseHandle(in);LocalFree(securityDescriptor);fail(23,L"Assinatura PE inválida no instalador.");
    }
    WORD sizeOfOpt=read_u16(ntHdr+4+16);
    const BYTE*opt=ntHdr+24;
    if(sizeOfOpt<160||read_u16(opt)!=0x020B){CloseHandle(in);LocalFree(securityDescriptor);fail(23,L"Formato PE32+ inválido no instalador.");}
    DWORD numRva=read_u32(opt+108);
    LONGLONG payloadEnd=total.QuadPart;
    if(numRva>4){
        DWORD secRva=read_u32(opt+144);
        DWORD secSize=read_u32(opt+148);
        if(secRva!=0||secSize!=0){
            if(secRva==0||secSize==0||(LONGLONG)secRva<(LONGLONG)lfanew+24+(LONGLONG)sizeOfOpt||(ULONGLONG)secRva+(ULONGLONG)secSize!=(ULONGLONG)total.QuadPart){
                CloseHandle(in);LocalFree(securityDescriptor);fail(23,L"Diretório de assinatura PE inválido no instalador.");
            }
            payloadEnd=(LONGLONG)secRva;
        }
    }
    if(payloadEnd<24){CloseHandle(in);LocalFree(securityDescriptor);fail(22,L"Instalador truncado ou inválido.");}

    DWORD tailWant=payloadEnd>=31?31:(DWORD)payloadEnd;
    BYTE tail[31];
    if(!read_exact_at(in,payloadEnd-(LONGLONG)tailWant,tail,tailWant)){CloseHandle(in);LocalFree(securityDescriptor);fail(22,L"Não foi possível localizar o pacote interno.");}
    BYTE magic[16]={'A','L','P','H','A','S','E','T','U','P','Z','I','P','0','1','!'};
    int foundTrailer=0;
    ULONGLONG size=0;
    LONGLONG trailerOffset=0;
    for(DWORD pad=0;pad<=7;pad++){
        if(tailWant<24+pad)break;
        int zeroPad=1;
        for(DWORD k=0;k<pad;k++){if(tail[tailWant-1-k]!=0){zeroPad=0;break;}}
        if(!zeroPad)break;
        const BYTE*tr=tail+tailWant-pad-24;
        if(bytes_equal(tr,magic,16)){
            size=read_u64(tr+16);
            trailerOffset=payloadEnd-(LONGLONG)pad-24;
            foundTrailer=1;
            break;
        }
    }
    if(!foundTrailer){CloseHandle(in);LocalFree(securityDescriptor);fail(23,L"Pacote interno do instalador inválido.");}
    if(size==0||size>(ULONGLONG)trailerOffset){CloseHandle(in);LocalFree(securityDescriptor);fail(24,L"Tamanho do pacote interno inválido.");}
    LARGE_INTEGER payloadPos={trailerOffset-(LONGLONG)size};
    if(!SetFilePointerEx(in,payloadPos,0,FILE_BEGIN)){CloseHandle(in);LocalFree(securityDescriptor);fail(24,L"Posição do pacote interno inválida.");}
    HANDLE out=CreateFileW(zip,GENERIC_WRITE,0,&securityAttributes,CREATE_NEW,FILE_ATTRIBUTE_NORMAL|FILE_FLAG_OPEN_REPARSE_POINT,0);
    LocalFree(securityDescriptor);
    if(out==INVALID_HANDLE_VALUE){CloseHandle(in);fail(25,L"Não foi possível criar o pacote temporário privado.");}
    ULONGLONG left=size;
    while(left){
        DWORD want=left>65536?65536:(DWORD)left,got=0,written=0;
        if(!ReadFile(in,g_buffer,want,&got,0)||got==0||!WriteFile(out,g_buffer,got,&written,0)||written!=got){CloseHandle(in);CloseHandle(out);fail(26,L"Falha ao extrair o pacote interno.");}
        left-=got;
    }
    CloseHandle(in);CloseHandle(out);

    set_env_or_fail(L"COR_ENABLE_PROFILING",0);
    set_env_or_fail(L"COR_PROFILER",0);
    set_env_or_fail(L"COR_PROFILER_PATH",0);
    set_env_or_fail(L"COMPLUS_ProfAPI_ProfilerCompatibilitySetting",0);
    set_env_or_fail(L"DOTNET_STARTUP_HOOKS",0);
    set_env_or_fail(L"PSModulePath",psmod);

    set_env_or_fail(L"ALPHA_PAYLOAD_ZIP",zip);
    set_env_or_fail(L"ALPHA_PAYLOAD_DIR",dir);
    set_env_or_fail(L"ALPHA_SETUP_EXE",self);

    BOOL isUpdate=has_exact_arg(original,L"/update");
    BOOL hasDesktop=has_exact_arg(original,L"/desktop");
    BOOL hasNoDesktop=has_exact_arg(original,L"/nodesktop");
    BOOL hasNoTutorial=has_exact_arg(original,L"/notutorial");
    BOOL hasTutorial=has_exact_arg(original,L"/tutorial");
    BOOL relaunchIfRunning=has_exact_arg(original,L"/relaunch-if-running");

    if(has_exact_arg(original,L"/uninstall"))set_env_or_fail(L"ALPHA_SETUP_MODE",L"Uninstall");
    else if(has_exact_arg(original,L"/repair"))set_env_or_fail(L"ALPHA_SETUP_MODE",L"Repair");
    else set_env_or_fail(L"ALPHA_SETUP_MODE",L"Auto");

    set_env_or_fail(L"ALPHA_SETUP_SILENT",g_silent?L"1":L"0");
    set_env_or_fail(L"ALPHA_SETUP_UPDATE",isUpdate?L"1":L"0");
    set_env_or_fail(L"ALPHA_SETUP_DESKTOP",hasNoDesktop?L"0":(hasDesktop?L"1":(isUpdate?L"auto":L"0")));
    set_env_or_fail(L"ALPHA_SETUP_LAUNCH",has_exact_arg(original,L"/nolaunch")?L"0":L"1");
    set_env_or_fail(L"ALPHA_SETUP_PRESERVE",has_exact_arg(original,L"/purgedata")?L"0":L"1");
    set_env_or_fail(L"ALPHA_SETUP_DEFERRED",has_exact_arg(original,L"/deferred")?L"1":L"0");
    set_env_or_fail(L"ALPHA_SETUP_NOTUTORIAL",hasTutorial?L"0":(hasNoTutorial?L"1":(isUpdate?L"auto":L"0")));
    set_env_or_fail(L"ALPHA_SETUP_RELAUNCH_IF_RUNNING",relaunchIfRunning?L"1":L"0");

    append_cmd(L"\"");append_cmd(ps);
    append_cmd(L"\" -NoProfile -STA -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -Command \"");
    append_cmd(L"$ErrorActionPreference='Stop';$code=1;try{Import-Module (Join-Path $PSHOME 'Modules\\Microsoft.PowerShell.Utility\\Microsoft.PowerShell.Utility.psd1');");
    append_cmd(L"$root=[IO.Path]::GetFullPath($env:ALPHA_PAYLOAD_DIR).TrimEnd('\\');$prefix=$root+'\\';Add-Type -AssemblyName System.IO.Compression;Add-Type -AssemblyName System.IO.Compression.FileSystem;");
    append_cmd(L"$stream=[IO.File]::Open($env:ALPHA_PAYLOAD_ZIP,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read);try{$archive=[IO.Compression.ZipArchive]::new($stream,[IO.Compression.ZipArchiveMode]::Read,$false);try{$zipSeen=@{};$extract=New-Object System.Collections.Generic.List[object];foreach($entry in @($archive.Entries)){$name=([string]$entry.FullName).Replace('/','\\');if([string]::IsNullOrWhiteSpace($name)-or[string]::IsNullOrWhiteSpace([string]$entry.Name)-or$name.EndsWith('\\')){throw ('Entrada ZIP de diretório ou vazia recusada: '+$name)};if($name -match '^[\\/]' -or $name -match '^[A-Za-z]:' ){throw ('Caminho absoluto recusado no ZIP: '+$name)};$parts=$name.Split('\\');if($parts -contains '' -or $parts -contains '.' -or $parts -contains '..'){throw ('Componente inseguro no ZIP: '+$name)};foreach($part in $parts){if($part.EndsWith('.')-or$part.EndsWith(' ')-or$part.IndexOfAny([char[]]('<','>',':',[char]34,'|','?','*'))-ge 0){throw ('Nome Windows inválido no ZIP: '+$name)};$base=$part.Split('.')[0];if($base -match '^(?i:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$'){throw ('Nome de dispositivo recusado no ZIP: '+$name)}};$key=$name.ToLowerInvariant();if($zipSeen.ContainsKey($key)){throw ('Entrada ZIP duplicada por caixa: '+$name)};$dest=[IO.Path]::GetFullPath((Join-Path $root $name));if(-not $dest.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase)){throw ('Entrada ZIP escaparia da pasta privada: '+$name)};if(Test-Path -LiteralPath $dest){throw ('Destino ZIP já existe: '+$name)};$zipSeen[$key]=$true;$extract.Add([pscustomobject]@{Entry=$entry;Destination=$dest})};foreach($item in $extract){[IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($item.Destination))|Out-Null;[IO.Compression.ZipFileExtensions]::ExtractToFile($item.Entry,$item.Destination,$false)}}finally{if($archive){$archive.Dispose()}}}finally{$stream.Dispose()};");
    append_cmd(L"Remove-Item -LiteralPath $env:ALPHA_PAYLOAD_ZIP -Force;");
    append_cmd(L"$sum=Join-Path $root 'SHA256SUMS.txt';");
    append_cmd(L"if(-not(Test-Path -LiteralPath $sum -PathType Leaf)){throw 'SHA256SUMS.txt ausente no instalador.'};$seen=@{};");
    append_cmd(L"foreach($line in @(Get-Content -LiteralPath $sum -Encoding UTF8)){if([string]::IsNullOrWhiteSpace($line)){continue};if($line -notmatch '^([A-Fa-f0-9]{64})\\s+\\*?(.+)$'){throw ('Linha de checksum inválida: '+$line)};$expected=$matches[1].ToUpperInvariant();$rel=$matches[2].Trim().Replace('/','\\');$parts=@($rel.Split('\\')|Where-Object{$_ -ne ''});if($rel -match '^[\\\\/]' -or $rel -match '^[A-Za-z]:' -or $parts -contains '..' -or [string]::IsNullOrWhiteSpace($rel)){throw ('Caminho inseguro no checksum: '+$rel)};if([IO.Path]::GetFileName($rel) -ieq 'SHA256SUMS.txt'){throw 'O checksum não pode declarar a si próprio.'};$key=$rel.ToLowerInvariant();if($seen.ContainsKey($key)){throw ('Caminho duplicado no checksum: '+$rel)};$full=[IO.Path]::GetFullPath((Join-Path $root $rel));if(-not($full.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase))){throw ('Arquivo fora do pacote: '+$rel)};if(-not(Test-Path -LiteralPath $full -PathType Leaf)){throw ('Arquivo ausente no pacote: '+$rel)};if((Get-FileHash -LiteralPath $full -Algorithm SHA256).Hash -ne $expected){throw ('Hash divergente no pacote: '+$rel)};$seen[$key]=$true};");
    append_cmd(L"$files=@(Get-ChildItem -LiteralPath $root -Recurse -File -Force|Where-Object{$_.FullName -ine $sum});if($files.Count -ne $seen.Count){throw 'Quantidade de arquivos do pacote diverge do checksum.'};foreach($file in $files){$rel=$file.FullName.Substring($prefix.Length).ToLowerInvariant();if(-not $seen.ContainsKey($rel)){throw ('Arquivo não declarado no checksum: '+$rel)}};");
    append_cmd(L"$check=& (Join-Path $root 'scripts\\Setup-Wizard.ps1') -PayloadRoot $root -InstallerPath $env:ALPHA_SETUP_EXE -Mode $env:ALPHA_SETUP_MODE -Silent:($env:ALPHA_SETUP_SILENT-eq'1') -DesktopShortcut:($env:ALPHA_SETUP_DESKTOP-eq'1') -LaunchAfterInstall:($env:ALPHA_SETUP_LAUNCH-eq'1') -PreserveData:($env:ALPHA_SETUP_PRESERVE-eq'1') -Deferred:($env:ALPHA_SETUP_DEFERRED-eq'1') -DoNotShowTutorial:($env:ALPHA_SETUP_NOTUTORIAL-eq'1');$code=if($null-ne$LASTEXITCODE){$LASTEXITCODE}elseif($?){0}else{1}");
    append_cmd(L"}catch{if($env:ALPHA_SETUP_SILENT-eq'1'){[Console]::Error.WriteLine($_.Exception.Message)}else{Add-Type -AssemblyName System.Windows.Forms;[Windows.Forms.MessageBox]::Show($_.Exception.Message,'AutoRunner Setup','OK','Error')|Out-Null};$code=1}finally{Remove-Item -LiteralPath $env:ALPHA_PAYLOAD_ZIP -Force -ErrorAction SilentlyContinue;Get-ChildItem -LiteralPath $env:ALPHA_PAYLOAD_DIR -Force -ErrorAction SilentlyContinue|Remove-Item -Recurse -Force -ErrorAction SilentlyContinue;Remove-Item -LiteralPath $env:ALPHA_PAYLOAD_DIR -Force -ErrorAction SilentlyContinue};exit $code\"");

    STARTUPINFOW si={0};PROCESS_INFORMATION pi={0};si.cb=sizeof(si);si.dwFlags=STARTF_USESHOWWINDOW;si.wShowWindow=SW_HIDE;
    if(!CreateProcessW(ps,cmd,0,0,0,CREATE_NO_WINDOW,0,sys,&si,&pi))fail(27,L"Não foi possível iniciar o instalador PowerShell.");
    WaitForSingleObject(pi.hProcess,INFINITE);DWORD code=1;if(!GetExitCodeProcess(pi.hProcess,&code))code=1;CloseHandle(pi.hThread);CloseHandle(pi.hProcess);cleanup_temp();ExitProcess(code);
}
