// The program inside "<name>.app" (built by launcher.mjs, macOS). Its own signed identity is what System Settings shows
// for the dashboard's permissions (instead of "node"), as macOS attributes what a child process does to its parent.
//   --serve <program> <args…>   the login service: runs the server as a child, hands signals on, ends with it
//   no arguments (opened)       runs the start script, which starts the dashboard if needed and opens its window
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <string.h>
#include <sys/wait.h>

extern char **environ;
static void nothing(int sig) { (void)sig; }

int main(int argc, char **argv) {
  char *open_args[] = { "/bin/bash", START_SCRIPT, NULL };
  char **cmd = argc > 2 && strcmp(argv[1], "--serve") == 0 ? argv + 2 : open_args;
  sigset_t set, none;
  sigemptyset(&none); sigemptyset(&set);
  sigaddset(&set, SIGTERM); sigaddset(&set, SIGINT); sigaddset(&set, SIGHUP); sigaddset(&set, SIGCHLD);
  signal(SIGCHLD, nothing); // without a handler macOS drops it, also while it is blocked
  sigprocmask(SIG_BLOCK, &set, NULL);
  posix_spawnattr_t attr;
  posix_spawnattr_init(&attr);
  posix_spawnattr_setsigmask(&attr, &none);
  posix_spawnattr_setflags(&attr, POSIX_SPAWN_SETSIGMASK);
  pid_t pid;
  int err = posix_spawn(&pid, cmd[0], NULL, &attr, cmd, environ);
  if (err) { fprintf(stderr, "%s: %s\n", cmd[0], strerror(err)); return 127; }
  for (;;) {
    int sig = 0, status;
    sigwait(&set, &sig);
    if (sig != SIGCHLD) { kill(pid, sig); continue; }
    if (waitpid(pid, &status, WNOHANG) != pid) continue;
    if (WIFEXITED(status)) return WEXITSTATUS(status);
    if (WIFSIGNALED(status)) return 128 + WTERMSIG(status);
  }
}
