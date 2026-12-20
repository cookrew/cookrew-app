// A copy of github.com/wlynxg/anet v0.0.5 (BSD 3-Clause, see LICENSE) that
// links on Android without -checklinkname=0: native/go.mod replaces the
// module with this directory. pion/transport lists the network interfaces
// through it, because Android 11 and later refuse net.Interfaces.
module github.com/wlynxg/anet

go 1.20
