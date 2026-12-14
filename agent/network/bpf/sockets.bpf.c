// SPDX-License-Identifier: GPL-2.0-only
//
// Kernel fields below are CO-RE relocation declarations. They identify
// fields by name without relying on the running kernel's struct layouts.
typedef unsigned char u8;
typedef unsigned short u16;
typedef unsigned int u32;
typedef unsigned long long u64;
typedef int s32;
typedef long long s64;

#define CORE __attribute__((preserve_access_index))
#define SEC(name) __attribute__((section(name), used))
#define INLINE static __attribute__((always_inline)) inline
#define READ(dst, field) probe_read_kernel(&(dst), sizeof(dst), &(field))
#define FIELD_EXISTS(field) __builtin_preserve_field_info(field, 2)
#define MAP_INT(name, value) int (*name)[value]
#define MAP_TYPE(name, type) type *name

enum {
    MAP_HASH = 1,
    MAP_ARRAY = 2,
    NOEXIST = 1,
    INET4 = 2,
    INET6 = 10,
    TCP = 6,
};

static void *(*map_lookup)(const void *, const void *) = (void *)1;
static long (*map_update)(const void *, const void *, const void *, u64) = (void *)2;
static u64 (*monotonic_ns)(void) = (void *)5;
static u64 (*current_pid_tgid)(void) = (void *)14;
static u64 (*current_uid_gid)(void) = (void *)15;
static void *(*current_task)(void) = (void *)35;
static long (*probe_read_kernel)(void *, u32, const void *) = (void *)113;

struct ns_common {
    u32 inum;
} CORE;

struct net {
    struct ns_common ns;
} CORE;

typedef struct {
    struct net *net;
} CORE possible_net_t;

struct in6_addr {
    u8 address[16];
} CORE;

struct sock_common {
    u32 skc_daddr;
    u32 skc_rcv_saddr;
    u16 skc_dport;
    u16 skc_num;
    u16 skc_family;
    possible_net_t skc_net;
    struct in6_addr skc_v6_daddr;
    struct in6_addr skc_v6_rcv_saddr;
} CORE;

struct sock {
    struct sock_common __sk_common;
    u16 sk_protocol;
} CORE;

struct socket {
    struct sock *sk;
} CORE;

struct msghdr {
    void *msg_name;
    int msg_namelen;
} CORE;

struct task_struct {
    struct task_struct *group_leader;
    struct task_struct *real_parent;
    u64 start_boottime;
    int tgid;
    char comm[16];
} CORE;

struct sockaddr_v4 {
    u16 family;
    u16 port;
    u8 address[4];
    u8 padding[8];
};

struct sockaddr_v6 {
    u16 family;
    u16 port;
    u32 flowinfo;
    u8 address[16];
    u32 scope;
};

struct process_key {
    u64 birth;
    u32 pid;
    char name[16];
    u32 padding;
};

struct connection_key {
    u64 slice;
    u64 window_start;
    struct process_key process[3];
    u32 uid;
    u32 netns;
    u16 family;
    u16 protocol;
    u16 lport;
    u16 rport;
    u8 local[16];
    u8 remote[16];
    u8 remote_known;
    u8 padding[7];
};

struct transfer_counters {
    u64 send_bytes;
    u64 recv_bytes;
    u64 send_ops;
    u64 recv_ops;
};

struct wall_clock {
    u64 offset;
    s64 zone_offset;
};

const volatile u64 poll_ns = 1000000000ULL;
const volatile u64 window_ns = 10000000000ULL;

struct {
    MAP_INT(type, MAP_HASH);
    MAP_INT(max_entries, 65536);
    MAP_TYPE(key, struct connection_key);
    MAP_TYPE(value, struct transfer_counters);
} connections SEC(".maps");

struct {
    MAP_INT(type, MAP_ARRAY);
    MAP_INT(max_entries, 1);
    MAP_TYPE(key, u32);
    MAP_TYPE(value, struct wall_clock);
} clock_calibration SEC(".maps");

struct {
    MAP_INT(type, MAP_ARRAY);
    MAP_INT(max_entries, 1);
    MAP_TYPE(key, u32);
    MAP_TYPE(value, u64);
} dropped_operations SEC(".maps");

INLINE struct task_struct *group_leader(struct task_struct *task)
{
    struct task_struct *leader = 0;
    if (task)
        READ(leader, task->group_leader);
    return leader;
}

INLINE struct task_struct *record_process(struct process_key *key, struct task_struct *task)
{
    struct task_struct *parent = 0;
    if (!task)
        return 0;
    READ(key->pid, task->tgid);
    if (!key->pid)
        return 0;
    READ(key->birth, task->start_boottime);
    READ(key->name, task->comm);
    READ(parent, task->real_parent);
    return group_leader(parent);
}

INLINE u16 port_from_network(u16 port)
{
    return __builtin_bswap16(port);
}

INLINE void read_remote_name(struct connection_key *key, struct msghdr *msg)
{
    void *name = 0;
    int length = 0;
    u16 family = 0;
    if (!msg || key->protocol == TCP)
        return;
    READ(name, msg->msg_name);
    READ(length, msg->msg_namelen);
    if (!name || length < (int)sizeof(family) ||
        probe_read_kernel(&family, sizeof(family), name))
        return;

    if (family == INET4 && length >= (int)sizeof(struct sockaddr_v4)) {
        struct sockaddr_v4 peer;
        if (probe_read_kernel(&peer, sizeof(peer), name))
            return;
        __builtin_memset(key->remote, 0, sizeof(key->remote));
        if (key->family == INET6) {
            key->remote[10] = 255;
            key->remote[11] = 255;
            __builtin_memcpy(key->remote + 12, peer.address, sizeof(peer.address));
        } else {
            __builtin_memcpy(key->remote, peer.address, sizeof(peer.address));
        }
        key->rport = port_from_network(peer.port);
        key->remote_known = 1;
    } else if (family == INET6 && key->family == INET6 &&
               length >= (int)sizeof(struct sockaddr_v6)) {
        struct sockaddr_v6 peer;
        if (probe_read_kernel(&peer, sizeof(peer), name))
            return;
        __builtin_memcpy(key->remote, peer.address, sizeof(peer.address));
        key->rport = port_from_network(peer.port);
        key->remote_known = 1;
    }
}

INLINE int read_connection(struct connection_key *key, struct sock *sk, struct msghdr *msg)
{
    struct net *net = 0;
    READ(key->family, sk->__sk_common.skc_family);
    switch (key->family) {
    case INET4:
        probe_read_kernel(key->local, 4, &sk->__sk_common.skc_rcv_saddr);
        probe_read_kernel(key->remote, 4, &sk->__sk_common.skc_daddr);
        break;
    case INET6:
        if (!FIELD_EXISTS(sk->__sk_common.skc_v6_rcv_saddr) ||
            !FIELD_EXISTS(sk->__sk_common.skc_v6_daddr))
            return 0;
        READ(key->local, sk->__sk_common.skc_v6_rcv_saddr);
        READ(key->remote, sk->__sk_common.skc_v6_daddr);
        break;
    default:
        return 0;
    }
    u16 remote_port = 0;
    READ(remote_port, sk->__sk_common.skc_dport);
    key->rport = port_from_network(remote_port);
    READ(key->lport, sk->__sk_common.skc_num);
    READ(key->protocol, sk->sk_protocol);
    u64 addr[2];
    __builtin_memcpy(addr, key->remote, sizeof(addr));
    key->remote_known = remote_port || addr[0] || addr[1];
    read_remote_name(key, msg);

    if (FIELD_EXISTS(sk->__sk_common.skc_net.net))
        READ(net, sk->__sk_common.skc_net.net);
    if (net)
        READ(key->netns, net->ns.inum);
    return 1;
}

INLINE int account(struct sock *sk, struct msghdr *message, s64 result, int sending)
{
    if (result <= 0 || !sk)
        return 0;
    struct connection_key key = {};
    if (!read_connection(&key, sk, message))
        return 0;

    const u32 zero = 0;
    struct wall_clock *clock = map_lookup(&clock_calibration, &zero);
    if (!clock)
        return 0;
    // Keep a monotonic poll slice separate from the wall-clock aggregation
    // window. The reader waits one slice before draining a closed slice.
    const u64 day_ns = 86400000000000ULL;
    const u64 now = monotonic_ns();
    const u64 local_time = now + clock->offset + clock->zone_offset;
    const u64 day_start = local_time / day_ns * day_ns;
    const u64 period = window_ns;
    key.slice = now / poll_ns;
    key.window_start = day_start + (local_time - day_start) / period * period - clock->zone_offset;
    key.uid = (u32)current_uid_gid();
    struct task_struct *task = group_leader(current_task());
    task = record_process(&key.process[0], task);
    task = record_process(&key.process[1], task);
    record_process(&key.process[2], task);
    key.process[0].pid = current_pid_tgid() >> 32;

    struct transfer_counters *counts = map_lookup(&connections, &key);
    if (!counts) {
        struct transfer_counters initial = {};
        if (sending) {
            initial.send_bytes = result;
            initial.send_ops = 1;
        } else {
            initial.recv_bytes = result;
            initial.recv_ops = 1;
        }
        if (!map_update(&connections, &key, &initial, NOEXIST))
            return 0;
        // A concurrent writer may have inserted the key since our lookup.
        counts = map_lookup(&connections, &key);
        if (!counts) {
            u64 *dropped = map_lookup(&dropped_operations, &zero);
            if (dropped)
                __sync_fetch_and_add(dropped, 1);
            return 0;
        }
    }
    if (sending) {
        __sync_fetch_and_add(&counts->send_bytes, result);
        __sync_fetch_and_add(&counts->send_ops, 1);
    } else {
        __sync_fetch_and_add(&counts->recv_bytes, result);
        __sync_fetch_and_add(&counts->recv_ops, 1);
    }
    return 0;
}

INLINE int account_socket(struct socket *socket, struct msghdr *message, s64 result, int sending)
{
    struct sock *sk = 0;
    if (result <= 0 || !socket || READ(sk, socket->sk))
        return 0;
    return account(sk, message, result, sending);
}

// The fexit argument slots are the arguments of the socket-family callback
// followed by its return value.
#define SEND_HOOK(fn, kernel)                          \
    SEC("fexit/" #kernel) int fn(u64 *ctx)             \
    {                                                 \
        return account_socket((void *)ctx[0], (void *)ctx[1], (s32)ctx[3], 1); \
    }

#define RECV_HOOK(fn, kernel)                          \
    SEC("fexit/" #kernel) int fn(u64 *ctx)             \
    {                                                 \
        return account_socket((void *)ctx[0], (void *)ctx[1], (s32)ctx[4], 0); \
    }

SEND_HOOK(send_v4, inet_sendmsg)
SEND_HOOK(send_v6, inet6_sendmsg)
RECV_HOOK(recv_v4, inet_recvmsg)
RECV_HOOK(recv_v6, inet6_recvmsg)
RECV_HOOK(recv_common, sock_common_recvmsg)

// On older kernels the generic inet_sendpage fallback invokes sendmsg.
// Hook the TCP implementation directly so that fallback is counted once.
SEC("fexit/tcp_sendpage")
int send_page(u64 *ctx)
{
    return account((void *)ctx[0], 0, (s32)ctx[5], 1);
}

SEC("fexit/tcp_splice_read")
int recv_splice(u64 *ctx)
{
    return account_socket((void *)ctx[0], 0, (s64)ctx[5], 0);
}

SEC("fexit/mptcp_splice_read")
int recv_mptcp_splice(u64 *ctx)
{
    return account_socket((void *)ctx[0], 0, (s64)ctx[5], 0);
}

char _license[] SEC("license") = "GPL";
