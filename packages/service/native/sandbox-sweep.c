// interleaf-sandbox-sweep: ends every process of the current user that runs in one verification's
// sandbox.
//
// Usage: interleaf-sandbox-sweep MARKER DENIED
//
// A verification's profile allows looking up the Mach service MARKER, a name unique to that
// verification that no service registers, and denies looking up DENIED. A process belongs to the
// verification when it runs in a sandbox, its sandbox allows MARKER, and its sandbox denies
// DENIED. A process cannot leave its sandbox, so this finds every process the verification
// started, whatever its process group, session, or parent. Other sandboxes either deny MARKER,
// which they have never heard of, or allow every lookup, DENIED included.
//
// The sweep sends SIGKILL to each such process and repeats until none is left, so that a process
// forked between two passes is ended in the next one. It prints the number of processes its first
// pass found and exits 0, or exits 2 when processes are still alive after every pass, and 64 on
// wrong usage.

#include <errno.h>
#include <libproc.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/proc.h>
#include <sys/proc_info.h>
#include <unistd.h>

// libsystem_sandbox exports sandbox_check without a public declaration. It answers 0 when the
// process's sandbox allows the operation, 1 when it denies it, and -1 on error; with no
// operation, 1 when the process runs in a sandbox.
extern int sandbox_check(pid_t pid, const char *operation, int type, ...);

enum {
  SANDBOX_FILTER_NONE = 0,
  SANDBOX_FILTER_GLOBAL_NAME = 2,
  SANDBOX_CHECK_NO_REPORT = 0x40000000,
};

enum { PASSES = 400, PASS_DELAY_US = 5000 };

static int in_verification(pid_t pid, const char *marker, const char *denied) {
  const int lookup = SANDBOX_FILTER_GLOBAL_NAME | SANDBOX_CHECK_NO_REPORT;
  return sandbox_check(pid, NULL, SANDBOX_FILTER_NONE) == 1 &&
         sandbox_check(pid, "mach-lookup", lookup, marker) == 0 &&
         sandbox_check(pid, "mach-lookup", lookup, denied) == 1;
}

int main(int argc, char **argv) {
  if (argc != 3) {
    fprintf(stderr, "usage: interleaf-sandbox-sweep MARKER DENIED\n");
    return 64;
  }
  const char *marker = argv[1];
  const char *denied = argv[2];
  const uid_t uid = getuid();
  const pid_t self = getpid();
  long found = 0;

  for (int pass = 0; pass < PASSES; pass += 1) {
    int count = proc_listallpids(NULL, 0);
    if (count <= 0) {
      perror("interleaf-sandbox-sweep: proc_listallpids");
      return 1;
    }
    size_t capacity = (size_t)count + 256;
    pid_t *pids = calloc(capacity, sizeof(pid_t));
    if (pids == NULL) {
      perror("interleaf-sandbox-sweep: calloc");
      return 1;
    }
    count = proc_listallpids(pids, (int)(capacity * sizeof(pid_t)));
    if (count < 0) {
      perror("interleaf-sandbox-sweep: proc_listallpids");
      free(pids);
      return 1;
    }

    long alive = 0;
    for (int index = 0; index < count; index += 1) {
      pid_t pid = pids[index];
      if (pid <= 1 || pid == self) continue;
      struct proc_bsdshortinfo info;
      if (proc_pidinfo(pid, PROC_PIDT_SHORTBSDINFO, 0, &info, sizeof info) != sizeof info) {
        continue;
      }
      if (info.pbsi_ruid != uid || info.pbsi_status == SZOMB) continue;
      if (!in_verification(pid, marker, denied)) continue;
      alive += 1;
      if (pass == 0) found += 1;
      if (kill(pid, SIGKILL) != 0 && errno != ESRCH) {
        fprintf(stderr, "interleaf-sandbox-sweep: kill %d: %s\n", (int)pid, strerror(errno));
      }
    }
    free(pids);
    if (alive == 0) {
      printf("%ld\n", found);
      return 0;
    }
    usleep(PASS_DELAY_US);
  }
  fprintf(stderr, "interleaf-sandbox-sweep: processes of the verification survived SIGKILL\n");
  return 2;
}
