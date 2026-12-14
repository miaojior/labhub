// SPDX-License-Identifier: GPL-2.0-only
typedef unsigned char u8;
typedef unsigned short u16;
typedef unsigned int u32;
typedef unsigned long long u64;

#define SEC(name) __attribute__((section(name), used))
#define MAP_INT(name, value) int (*name)[value]
#define MAP_TYPE(name, type) type *name

enum {
    LRU_HASH = 9,
    RINGBUF = 27,
    INET4 = 2,
    INET6 = 10,
    HOST_SIZE = 256,
    ADDR_LIMIT = 8,
};

static void *(*map_lookup)(const void *, const void *) = (void *)1;
static long (*map_update)(const void *, const void *, const void *, u64) = (void *)2;
static long (*map_delete)(const void *, const void *) = (void *)3;
static u64 (*current_pid_tgid)(void) = (void *)14;
static long (*read_user)(void *, u32, const void *) = (void *)112;
static long (*read_user_str)(void *, u32, const void *) = (void *)114;
static long (*ring_output)(const void *, const void *, u64, u64) = (void *)130;

// Linux amd64 and arm64 pt_regs start with 64-bit registers. On amd64
// ax is the result and di/cx are arguments one and four. On arm64
// x0 is argument one and the result, and x3 is argument four.
const volatile u32 arm64_regs = 0;

// Linux LP64 libc addrinfo has three pointers after ai_addrlen. The
// canonical-name pointer is unused here.
struct user_addrinfo {
    int flags;
    int family;
    int socktype;
    int protocol;
    u32 addrlen;
    const void *addr;
    const char *canonname;
    const struct user_addrinfo *next;
};

struct user_sockaddr4 {
    u16 family;
    u16 port;
    u8 address[4];
    u8 reserved[8];
};

struct user_sockaddr6 {
    u16 family;
    u16 port;
    u32 flowinfo;
    u8 address[16];
    u32 scope;
};

struct domain_call {
    const struct user_addrinfo **result;
    char host[HOST_SIZE];
};

struct domain_event {
    u8 address[16];
    u32 family;
    char host[HOST_SIZE];
};

struct {
    MAP_INT(type, LRU_HASH);
    MAP_INT(max_entries, 8192);
    MAP_TYPE(key, u64);
    MAP_TYPE(value, struct domain_call);
} domain_calls SEC(".maps");

struct {
    MAP_INT(type, RINGBUF);
    MAP_INT(max_entries, 1 << 20);
} domain_events SEC(".maps");

SEC("uprobe")
int domain_enter(const volatile u64 *regs)
{
    u64 task = current_pid_tgid();
    // Read both layouts before selecting one. This keeps context loads at
    // fixed offsets, which the BPF verifier requires.
    u64 x0 = regs[0], x3 = regs[3];
    u64 di = regs[14], cx = regs[11];
    u32 arm64 = arm64_regs;
    const char *node = (const char *)(arm64 ? x0 : di);
    struct domain_call call = {
        .result = (const struct user_addrinfo **)(arm64 ? x3 : cx),
    };
    if (node && call.result && read_user_str(call.host, sizeof(call.host), node) > 1)
        map_update(&domain_calls, &task, &call, 0);
    else
        map_delete(&domain_calls, &task);
    return 0;
}

SEC("uretprobe")
int domain_return(const volatile u64 *regs)
{
    u64 task = current_pid_tgid();
    const struct domain_call *call = map_lookup(&domain_calls, &task);
    if (!call)
        return 0;

    const struct user_addrinfo *result = 0;
    u64 x0 = regs[0], ax = regs[10];
    int status = (int)(arm64_regs ? x0 : ax);
    if (status == 0 && read_user(&result, sizeof(result), call->result) == 0) {
        struct domain_event event = {};
        __builtin_memcpy(event.host, call->host, sizeof(event.host));
        #pragma clang loop unroll(disable)
        for (int i = 0; i < ADDR_LIMIT && result; i++) {
            struct user_addrinfo item;
            if (read_user(&item, sizeof(item), result) != 0)
                break;
            result = item.next;
            event.family = item.family;
            if (item.family == INET4 && item.addrlen >= sizeof(struct user_sockaddr4)) {
                struct user_sockaddr4 addr;
                if (read_user(&addr, sizeof(addr), item.addr) != 0)
                    continue;
                __builtin_memset(event.address, 0, sizeof(event.address));
                __builtin_memcpy(event.address, addr.address, sizeof(addr.address));
            } else if (item.family == INET6 && item.addrlen >= sizeof(struct user_sockaddr6)) {
                struct user_sockaddr6 addr;
                if (read_user(&addr, sizeof(addr), item.addr) != 0)
                    continue;
                __builtin_memcpy(event.address, addr.address, sizeof(addr.address));
            } else {
                continue;
            }
            ring_output(&domain_events, &event, sizeof(event), 0);
        }
    }
    map_delete(&domain_calls, &task);
    return 0;
}

char _license[] SEC("license") = "GPL";
