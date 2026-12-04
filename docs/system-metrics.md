# Resource details

Click the CPU/RAM pill in the monitor strip to open resource details for that
computer. The strip and details use the same sample and memory definition.
No terminal tab is created and no terminal program is started.

Local macOS details include per-core CPU, swap, and the processes using the
most CPU or resident memory. Process CPU uses one core as 100%, so a process
using multiple cores can exceed 100%. Resident memory is a per-process measure;
adding process rows does not reproduce the machine's total memory usage.

Process rankings cover only processes whose counters can be read. The panel
reports how many PIDs were listed, read, or could not be read in the final
snapshot. An unread PID can mean missing permission or a process that exited;
it is not automatically classified as a permission denial. An unavailable
enumeration is not reported as an empty, complete system list.

A session label is shown only when the current local core, its registered
terminal holder, and the terminal process identity and ancestry can be verified.
Older kept terminals without a matching process birth timestamp remain
unverified. Partial session coverage is shown explicitly. Unavailable identity,
permissions, or samples are reported as unavailable rather than guessed.
Process arguments are not displayed. The panel has no process termination
controls.

The normal strip keeps its existing refresh cadence. Detailed sampling runs
only while details are open, and a hidden Herdr window skips collection. The
summary and detail views share in-flight requests rather than starting two
collectors. Remote and unsupported platforms keep their summary and explicitly
report when details are unavailable.

The pinned Workspace Mods view calls `pinned_system_metrics --details` through
the theme's native command adapter. It does not require btop. The standalone
Workspace Mods Python helper retains summary compatibility; its detail support
is reported by the helper rather than assumed.
