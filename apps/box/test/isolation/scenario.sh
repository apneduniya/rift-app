#!/bin/bash
# Linux isolation test (ADR-0016, "Separate system users per member"), run as root in a throwaway
# container by src/isolation.linux.test.ts. Installs the real helper with install.sh, then acts as
# the box agent (`rift`) and checks who can read what. Prints `ok <name>` or `FAIL <name> ...`.
set -u
A=0199f0a1-0000-7000-8000-00000000000a # member with their own sign-in, shares it
B=0199f0a1-0000-7000-8000-00000000000b # member with their own sign-in
C=0199f0a1-0000-7000-8000-00000000000c # member from a box built before isolation (migrated)
G=0199f0a1-0000-7000-8000-0000000000aa # chat group
W=/workspace
CTL=/opt/rift/bin/rift-userctl

useradd --system --create-home --home-dir /var/lib/rift --shell /usr/sbin/nologin rift
install -m 755 /src/test/fake-cli /opt/fake/claude -D
install -m 755 /src/test/fake-cli /opt/fake/codex -D
# A box built before isolation: everything belongs to rift, 0700/0600.
mkdir -p $W/members/$C/inbox $W/accounts/$C/.claude
echo c-file >$W/members/$C/inbox/c.txt
echo c-cred >$W/accounts/$C/.claude/.credentials.json
chown -R rift:rift $W
chmod -R go-rwx $W
bash /src/isolation/install.sh $W /opt/fake/claude /opt/fake/codex /opt/fake:/usr/bin:/bin >/dev/null

agent() { runuser -u rift -- "$@"; }
ctl() { agent sudo -n $CTL "$@"; }
run() { # account scope id cli-args...
  local acct=$1 scope=$2 id=$3
  shift 3
  agent env RIFT_TURN_TOKEN=turn-token-test FOO=bar sudo -n $CTL run "$acct" "$scope" "$id" -- claude "$@"
}
check() {
  if [ "$2" = "$3" ]; then echo "ok $1"; else echo "FAIL $1: expected [$2] got [$3]"; fi
}
can_read() { run "$1" "$2" "$3" read "$4" | awk '{print $3}'; }

# --- set up as the agent would ----------------------------------------------------------------
ctl prepare
for id in $A $B; do
  ctl ensure-account $id
  ctl ensure-member $id
done
ctl ensure-group $G
# Inbox files, written by the agent (media upload): 0750 folder, 0640 files.
for d in members/$A members/$B groups/$G; do
  agent mkdir -m 750 $W/$d/inbox
  agent sh -c "umask 027; echo ${d##*/}-file > $W/$d/inbox/f.txt"
done
# Fake sign-ins, written by each owner's own CLI (as a real sign-in would be).
run $A none - write $W/accounts/$A/.claude/.credentials.json >/dev/null
run $B none - write $W/accounts/$B/.codex/auth.json >/dev/null

AF=$W/members/$A/inbox/f.txt
BF=$W/members/$B/inbox/f.txt
GF=$W/groups/$G/inbox/f.txt
ACRED=$W/accounts/$A/.claude/.credentials.json
BCRED=$W/accounts/$B/.codex/auth.json

# --- identity of a turn's process -------------------------------------------------------------
who=$(run $A members $B whoami)
check "shared-plan turn runs as A's user with B's folder group only" \
  "uid=$(printf 'm_%s' "$(printf %s $A | sha256sum | cut -c1-24)") gid=$(printf 'm_%s' "$(printf %s $B | sha256sum | cut -c1-24)")" \
  "$(echo "$who" | head -1 | sed 's/ groups=.*//')"
check "members' users come from their own id range (egress firewall)" yes \
  "$(u=$(stat -c %u $W/accounts/$A); g=$(stat -c %g $W/members/$B); [ "$u" -ge 70000 ] && [ "$u" -le 79999 ] && [ "$g" -ge 70000 ] && [ "$g" -le 79999 ] && echo yes || echo no)"
check "no supplementary groups" "1" "$(echo "$who" | head -1 | sed 's/.*groups=//' | tr ',' '\n' | wc -l)"
check "no new privileges, no capabilities" "nnp=1 capeff=0000000000000000" "$(echo "$who" | sed -n 2p)"
check "cwd and the sign-in's own folders" \
  "cwd=$W/members/$B home=$W/accounts/$A claude=$W/accounts/$A/.claude codex=$W/accounts/$A/.codex tmp=$W/accounts/$A/.tmp" \
  "$(echo "$who" | sed -n 3p)"
check "turn token passes, other env and sudo's own do not; umask 007" \
  "token=turn-token-test foo=none sudo_user=none umask=0007" "$(echo "$who" | sed -n 4p)"

# --- own turns ----------------------------------------------------------------------------------
check "A's turn reads A's folder" yes "$(can_read $A members $A $AF)"
check "A's turn reads A's own sign-in (inherent: the CLI needs it)" yes "$(can_read $A members $A $ACRED)"
check "A's turn cannot read B's folder" no "$(can_read $A members $A $BF)"
check "A's turn cannot read B's sign-in" no "$(can_read $A members $A $BCRED)"
check "A's turn cannot read the group's folder" no "$(can_read $A members $A $GF)"
check "B's turn cannot read A's folder" no "$(can_read $B members $B $AF)"
check "B's turn cannot read A's sign-in" no "$(can_read $B members $B $ACRED)"
check "B's turn reads B's folder" yes "$(can_read $B members $B $BF)"
check "nobody lists the members" no "$(run $A members $A list $W/members | awk '{print $3}')"
check "nobody lists the sign-ins" no "$(run $A members $A list $W/accounts | awk '{print $3}')"

# --- shared plan: B's turn on A's sign-in ------------------------------------------------------
check "shared: B's turn reads B's folder" yes "$(can_read $A members $B $BF)"
check "shared: B's turn cannot read A's private folder" no "$(can_read $A members $B $AF)"
check "shared: B's turn cannot read B's own sign-in either" no "$(can_read $A members $B $BCRED)"
check "shared: B's turn reads A's sign-in (residual risk, documented)" yes "$(can_read $A members $B $ACRED)"
check "shared: a note written in B's turn" yes "$(run $A members $B write $W/members/$B/note.txt | awk '{print $3}')"
check "shared: B's later own turn reads that note" yes "$(can_read $B members $B $W/members/$B/note.txt)"
check "shared: A's own turn cannot read that note" no "$(can_read $A members $A $W/members/$B/note.txt)"
check "shared: B's turn cannot write into A's folder" no "$(run $A members $B write $W/members/$A/x | awk '{print $3}')"

# --- group turn -------------------------------------------------------------------------------
check "group turn reads the group's folder" yes "$(can_read $A groups $G $GF)"
check "group turn cannot read the member's private folder" no "$(can_read $A groups $G $AF)"
check "group turn cannot read other members' folders" no "$(can_read $A groups $G $BF)"

# --- the agent ----------------------------------------------------------------------------------
check "the agent cannot read sign-ins" no "$(agent cat $ACRED >/dev/null 2>&1 && echo yes || echo no)"
check "the agent reads inbox files (transcription)" yes "$(agent cat $BF >/dev/null 2>&1 && echo yes || echo no)"
check "the agent deletes old inbox files (retention)" yes "$(agent rm -f $W/members/$B/inbox/f.txt && echo yes || echo no)"
check "the agent deletes files a turn wrote" yes "$(agent rm -f $W/members/$B/note.txt && echo yes || echo no)"

# --- per-turn argument files (Claude's MCP config with the turn token) -----------------------
agent mkdir -p -m 711 /tmp/rift-args
argdir=$(agent mktemp -d /tmp/rift-args/rift-claude-args-XXXXXX)
agent chmod 750 "$argdir"
agent sh -c "umask 027; echo token > $argdir/0-mcp-config.json"
grant() { agent sudo -n $CTL run "$1" "$2" "$3" --grant "$argdir" -- claude read "$argdir/0-mcp-config.json" | awk '{print $3}'; }
check "the turn reads its argument files" yes "$(grant $A members $B)"
check "another member's turn cannot read them" no "$(can_read $A members $A "$argdir/0-mcp-config.json")"

# --- the helper refuses --------------------------------------------------------------------------
refused() { if agent sudo -n $CTL "$@" >/dev/null 2>&1; then echo accepted; else echo refused; fi; }
check "refuses a path as an id" refused "$(refused ensure-account ../../etc)"
check "refuses an id with a shell in it" refused "$(refused ensure-member "$A;id")"
check "refuses any program but the two CLIs" refused "$(refused run $A members $B -- bash -c id)"
check "refuses a grant outside the argument folder" refused "$(refused run $A members $B --grant /etc -- claude whoami)"
check "refuses a turn as a user that does not exist" refused "$(refused run 0199f0a1-0000-7000-8000-00000000000d members $A -- claude whoami)"
check "refuses an unknown command" refused "$(refused useradd evil)"
check "the agent cannot run anything else as root" refused "$(if agent sudo -n /bin/id >/dev/null 2>&1; then echo accepted; else echo refused; fi)"

# --- migration of a box built before isolation ------------------------------------------------
check "migrated folder: group-owned and setgid" "rift:2770" "$(stat -c %U:%a $W/members/$C)"
check "migrated sign-in: owned by C's new user" "$(printf 'm_%s' "$(printf %s $C | sha256sum | cut -c1-24)")" "$(stat -c %U $W/accounts/$C/.claude/.credentials.json)"
check "migrated inbox file readable by C's turn" yes "$(can_read $C members $C $W/members/$C/inbox/c.txt)"
check "migrated inbox file not readable by A's turn" no "$(can_read $A members $A $W/members/$C/inbox/c.txt)"

# --- a killed sudo takes the CLI with it (parent-death signal) --------------------------------
runuser -u rift -- sudo -n $CTL run $A members $A -- claude sleep 300 &
sleep 1
check "CLI running before its sudo is killed" alive "$(pgrep -u "$(stat -c %U $W/accounts/$A)" >/dev/null && echo alive || echo none)"
sudo_pid=$(pgrep -U rift -x sudo | head -1)
kill -KILL "$sudo_pid"
sleep 1
check "CLI gone after its sudo is killed" none "$(pgrep -u "$(stat -c %U $W/accounts/$A)" >/dev/null && echo alive || echo none)"

# --- leaving the family ---------------------------------------------------------------------------
userA=$(stat -c %U $W/accounts/$A)
ctl remove-member $A
check "removed: sign-in and folder gone" "no no" "$( [ -e $W/accounts/$A ] && echo yes || echo no) $( [ -e $W/members/$A ] && echo yes || echo no)"
check "removed: user and group gone" "no no" "$(getent passwd $userA >/dev/null && echo yes || echo no) $(getent group $userA >/dev/null && echo yes || echo no)"
check "removed: B still works" yes "$(run $B members $B write $W/members/$B/after.txt | awk '{print $3}')"
echo done
