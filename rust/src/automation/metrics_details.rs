//! On-demand native counters. No command lines or working directories leave this collector.
use super::{mac, round1, which};
use crate::common::{capture_cmd_input, command, now, Result};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    mem,
    path::Path,
    time::{Duration, Instant},
};

#[derive(Clone, Debug)]
struct Process {
    pid: u32,
    ppid: u32,
    started: (u64, u64),
    observed_ticks: u64,
    cpu_ticks: u64,
    memory: u64,
    name: String,
}
fn same_process(a: &Process, b: &Process) -> bool {
    a.pid == b.pid && a.started == b.started
}
fn cpu_delta(before: &Process, after: &Process, elapsed_ticks: u64) -> Option<f64> {
    if !same_process(before, after) || elapsed_ticks == 0 {
        return None;
    }
    let delta = after.cpu_ticks.checked_sub(before.cpu_ticks)?;
    Some(round1(100. * delta as f64 / elapsed_ticks as f64))
}
fn name(chars: &[libc::c_char]) -> String {
    let bytes: Vec<u8> = chars
        .iter()
        .take_while(|c| **c != 0)
        .map(|c| *c as u8)
        .collect();
    // proc_bsdinfo names contain no argv, but reject separators and control characters anyway.
    String::from_utf8_lossy(&bytes)
        .rsplit('/')
        .next()
        .unwrap_or("")
        .chars()
        .filter(|c| !c.is_control())
        .take(64)
        .collect()
}
#[allow(deprecated)] // proc_taskinfo CPU counters and mach_absolute_time share Mach tick units.
fn process(pid: i32) -> Option<Process> {
    if pid <= 0 {
        return None;
    }
    let mut info: libc::proc_taskallinfo = unsafe { mem::zeroed() };
    let size = mem::size_of_val(&info) as i32;
    let got = unsafe {
        libc::proc_pidinfo(
            pid,
            libc::PROC_PIDTASKALLINFO,
            0,
            &mut info as *mut _ as *mut libc::c_void,
            size,
        )
    };
    if got != size || info.pbsd.pbi_pid != pid as u32 {
        return None;
    }
    let b = info.pbsd;
    let t = info.ptinfo;
    let mut label = name(&b.pbi_name);
    if label.is_empty() {
        label = name(&b.pbi_comm);
    }
    Some(Process {
        pid: pid as u32,
        ppid: b.pbi_ppid,
        started: (b.pbi_start_tvsec, b.pbi_start_tvusec),
        observed_ticks: unsafe { libc::mach_absolute_time() },
        cpu_ticks: t.pti_total_user.checked_add(t.pti_total_system)?,
        memory: t.pti_resident_size,
        name: label,
    })
}
#[derive(Default)]
struct Snapshot {
    processes: BTreeMap<u32, Process>,
    listed: usize,
    available: bool,
}
impl Snapshot {
    fn coverage(&self, snapshot: &str) -> Value {
        let read = self.processes.len();
        json!({"listed":self.listed,"read":read,"unread":self.listed.saturating_sub(read),
            "complete":self.available && read == self.listed,"available":self.available,
            "scope":"readable_processes","snapshot":snapshot})
    }
}
fn snapshot_with(pids: &[i32], mut read: impl FnMut(i32) -> Option<Process>) -> Snapshot {
    let unique: BTreeSet<i32> = pids.iter().copied().collect();
    let processes = unique
        .iter()
        .filter_map(|pid| read(*pid))
        .map(|p| (p.pid, p))
        .collect();
    Snapshot {
        processes,
        listed: unique.len(),
        available: true,
    }
}
fn processes() -> Result<Snapshot> {
    let count = unsafe { libc::proc_listallpids(std::ptr::null_mut(), 0) };
    if count <= 0 {
        return Err("Process list unavailable".into());
    }
    let capacity = (count as usize + 256).min(65_536);
    let mut pids = vec![0i32; capacity];
    let got = unsafe {
        libc::proc_listallpids(
            pids.as_mut_ptr().cast(),
            (capacity * mem::size_of::<i32>()) as i32,
        )
    };
    if got <= 0 {
        return Err("Process list unavailable".into());
    }
    if got as usize >= capacity {
        return Err("Process list exceeded sampling limit".into());
    }
    Ok(snapshot_with(&pids[..got as usize], process))
}

pub(super) fn core_ticks(host: libc::mach_port_t) -> Result<Vec<[u64; 4]>> {
    let (mut cpus, mut count) = (0, 0);
    let mut pointer: libc::processor_info_array_t = std::ptr::null_mut();
    let code = unsafe {
        libc::host_processor_info(
            host,
            libc::PROCESSOR_CPU_LOAD_INFO,
            &mut cpus,
            &mut pointer,
            &mut count,
        )
    };
    if code != libc::KERN_SUCCESS {
        return Err("Per-core CPU counters unavailable".into());
    }
    // The kernel owns the returned allocation until vm_deallocate, including malformed lengths.
    let valid =
        !pointer.is_null() && cpus > 0 && cpus <= 4096 && count as usize == cpus as usize * 4;
    let data = if valid {
        let values = unsafe { std::slice::from_raw_parts(pointer, count as usize) };
        values
            .chunks_exact(4)
            .map(|v| {
                [
                    v[0] as u32 as u64,
                    v[1] as u32 as u64,
                    v[2] as u32 as u64,
                    v[3] as u32 as u64,
                ]
            })
            .collect()
    } else {
        Vec::new()
    };
    if !pointer.is_null() {
        #[allow(deprecated)]
        unsafe {
            libc::vm_deallocate(
                libc::mach_task_self_,
                pointer as libc::vm_address_t,
                count as libc::vm_size_t * mem::size_of::<libc::integer_t>() as libc::vm_size_t,
            );
        }
    }
    if !valid {
        return Err("Invalid per-core CPU counters".into());
    }
    Ok(data)
}
pub(super) fn total_ticks(cores: &[[u64; 4]]) -> [u64; 4] {
    let mut ticks = [0u64; 4];
    for core in cores {
        for (total, value) in ticks.iter_mut().zip(core) {
            *total += value;
        }
    }
    ticks
}
fn core_deltas(a: &[[u64; 4]], b: &[[u64; 4]]) -> Option<Vec<f64>> {
    if a.is_empty() || a.len() != b.len() {
        return None;
    }
    a.iter()
        .zip(b)
        .map(|(x, y)| mac::busy(*x, *y).map(round1))
        .collect()
}
fn swap() -> Result<Value> {
    let mut usage: libc::xsw_usage = unsafe { mem::zeroed() };
    let mut size = mem::size_of_val(&usage);
    let mut mib = [libc::CTL_VM, libc::VM_SWAPUSAGE];
    let code = unsafe {
        libc::sysctl(
            mib.as_mut_ptr(),
            2,
            &mut usage as *mut _ as *mut _,
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    };
    if code != 0 || size != mem::size_of_val(&usage) {
        return Err("Swap counters unavailable".into());
    }
    Ok(json!({"used":usage.xsu_used,"total":usage.xsu_total}))
}

struct SessionRoots {
    roots: BTreeMap<u32, String>,
    listed: usize,
    verified: usize,
}
impl SessionRoots {
    fn status(&self) -> &str {
        if self.listed == self.verified {
            "verified_pid_ancestry"
        } else {
            "partial_pid_ancestry"
        }
    }
    fn coverage(&self) -> Value {
        json!({"listed":self.listed,"verified":self.verified,"unverified":self.listed-self.verified})
    }
}
fn stable<'a>(
    pid: u32,
    before: &BTreeMap<u32, Process>,
    after: &'a BTreeMap<u32, Process>,
    fresh: &BTreeMap<u32, Process>,
) -> Option<&'a Process> {
    let (a, b, c) = (before.get(&pid)?, after.get(&pid)?, fresh.get(&pid)?);
    (same_process(a, b) && same_process(b, c) && a.ppid == b.ppid && b.ppid == c.ppid).then_some(b)
}
fn reaches(
    pid: u32,
    targets: &BTreeSet<u32>,
    before: &BTreeMap<u32, Process>,
    after: &BTreeMap<u32, Process>,
    fresh: &BTreeMap<u32, Process>,
) -> bool {
    let mut cursor = pid;
    let mut visited = BTreeSet::new();
    while cursor > 1 && visited.len() < 128 && visited.insert(cursor) {
        let Some(p) = stable(cursor, before, after, fresh) else {
            return false;
        };
        if targets.contains(&cursor) {
            return true;
        }
        cursor = p.ppid;
    }
    false
}
fn terminal_start_matches(terminal: &Value, process: &Process) -> bool {
    let Some(created) = terminal["created_ms"].as_u64() else {
        return false;
    };
    // A kept terminal may expose a fresh program_started_ms. If the endpoint does
    // not expose it, old records cannot anchor the identity of a replacement PID.
    let expected = terminal["program_started_ms"].as_u64().unwrap_or(created);
    if expected < created {
        return false;
    }
    let Some(started) = process
        .started
        .0
        .checked_mul(1000)
        .and_then(|s| s.checked_add(process.started.1 / 1000))
    else {
        return false;
    };
    started >= expected.saturating_sub(100) && started <= expected.saturating_add(5000)
}
fn verified_roots(
    hello: &Value,
    status: &Value,
    value: &Value,
    before: &BTreeMap<u32, Process>,
    after: &BTreeMap<u32, Process>,
    fresh: &BTreeMap<u32, Process>,
) -> Result<SessionRoots> {
    let core = hello["core"]["id"]
        .as_str()
        .filter(|id| !id.is_empty())
        .ok_or("Herdr core identity unavailable")?;
    if status["core"]["id"].as_str() != Some(core) {
        return Err("Herdr core identity mismatch".into());
    }
    let server = status["pid"]
        .as_u64()
        .and_then(|pid| u32::try_from(pid).ok())
        .ok_or("Herdr server PID unavailable")?;
    if stable(server, before, after, fresh).is_none() {
        return Err("Herdr server process identity unavailable".into());
    }
    // Holders survive core upgrades, so both current and draining holders registered
    // by this same core are valid roots; ancestry to just the new server is not.
    let holders: BTreeSet<u32> = status["holders"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|holder| {
            holder["instance"].as_str().filter(|s| !s.is_empty())?;
            let pid = holder["pid"].as_u64().and_then(|p| u32::try_from(p).ok())?;
            stable(pid, before, after, fresh).map(|_| pid)
        })
        .collect();
    if holders.is_empty() {
        return Err("Herdr holder process identity unavailable".into());
    }
    let terminals = value["terminals"]
        .as_array()
        .ok_or("Herdr session list unavailable")?;
    let mut found = BTreeMap::new();
    let mut counts = BTreeMap::<u32, usize>::new();
    let mut listed = 0;
    let mut verified = 0;
    for terminal in terminals {
        let Some(address) = terminal["address"].as_str() else {
            continue;
        };
        if address.contains('/') || terminal["state"] != "live" {
            continue;
        }
        listed += 1;
        let Some(pid) = terminal["pid"].as_u64().and_then(|p| u32::try_from(p).ok()) else {
            continue;
        };
        let Some(root) = stable(pid, before, after, fresh) else {
            continue;
        };
        if !terminal_start_matches(terminal, root) || !reaches(pid, &holders, before, after, fresh)
        {
            continue;
        }
        *counts.entry(pid).or_default() += 1;
        found.insert(pid, session_label(terminal, address));
        verified += 1;
    }
    for (pid, count) in counts {
        if count > 1 {
            found.remove(&pid);
            verified -= count;
        }
    }
    Ok(SessionRoots {
        roots: found,
        listed,
        verified,
    })
}

fn session_label(terminal: &Value, address: &str) -> String {
    let app = terminal["status"]["app"].as_str().unwrap_or("");
    let app = match app {
        "codex" => "Codex",
        "claude-code" => "Claude",
        other => other,
    };
    let location = terminal["labels"]["where"].as_str().unwrap_or("");
    let safe = |value: &str| {
        value
            .chars()
            .filter(|c| !c.is_control())
            .take(96)
            .collect::<String>()
    };
    match (app.is_empty(), location.is_empty()) {
        (false, false) => format!("{} · {}", safe(app), safe(location)),
        (false, true) => format!("{} · {}", safe(app), safe(address)),
        (true, false) => safe(location),
        (true, true) => safe(address),
    }
}
fn session(
    pid: u32,
    before: &BTreeMap<u32, Process>,
    after: &BTreeMap<u32, Process>,
    roots: &BTreeMap<u32, String>,
) -> Option<String> {
    let mut cursor = pid;
    let mut visited = BTreeSet::new();
    while cursor > 1 && visited.len() < 128 && visited.insert(cursor) {
        let (a, b) = (before.get(&cursor)?, after.get(&cursor)?);
        if !same_process(a, b) {
            return None;
        }
        if let Some(label) = roots.get(&cursor) {
            return Some(label.clone());
        }
        cursor = b.ppid;
    }
    None
}
fn session_roots(
    before: &BTreeMap<u32, Process>,
    after: &BTreeMap<u32, Process>,
) -> Result<SessionRoots> {
    let hc = which("herdr-core")
        .or_else(|| which("hc"))
        .ok_or("Herdr core executable unavailable")?;
    let mut cmd = command(&hc);
    cmd.arg("connect");
    // One connection gives all replies the same endpoint. No second CLI lookup
    // can silently switch cores or extend the two-second command deadline.
    let request = [(1, "hello"), (2, "server.status"), (3, "terminal.list")]
        .into_iter()
        .map(|(id, method)| {
            format!(
                "{}\n",
                json!({"jsonrpc":"2.0","id":id,"method":method,"params":{}})
            )
        })
        .collect::<String>()
        .into_bytes();
    let (code, output, _) = capture_cmd_input(cmd, 2., request)?;
    if code != 0 || output.len() > 8 * 1024 * 1024 {
        return Err("Herdr session lookup unavailable".into());
    }
    let replies: BTreeMap<u64, Value> = output
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .filter_map(|line| Some((line["id"].as_u64()?, line["result"].clone())))
        .collect();
    let (Some(hello), Some(status), Some(terminals)) =
        (replies.get(&1), replies.get(&2), replies.get(&3))
    else {
        return Err("Herdr identity replies unavailable".into());
    };
    let fresh = processes()?;
    verified_roots(hello, status, terminals, before, after, &fresh.processes)
}

fn top_processes(
    before: &BTreeMap<u32, Process>,
    after: &BTreeMap<u32, Process>,
    roots: &BTreeMap<u32, String>,
) -> Vec<Value> {
    let mut rows: Vec<Value> = after
        .values()
        .map(|p| {
            let cpu = before.get(&p.pid).and_then(|a| {
                let elapsed = p.observed_ticks.checked_sub(a.observed_ticks)?;
                cpu_delta(a, p, elapsed)
            });
            let mut row =
                json!({"pid":p.pid,"ppid":p.ppid,"name":p.name,"cpu":cpu,"memory":p.memory});
            if let Some(label) = session(p.pid, before, after, roots) {
                row["session"] = label.into();
            }
            row
        })
        .collect();
    rows.sort_by(|a, b| {
        b["cpu"]
            .as_f64()
            .unwrap_or(-1.)
            .total_cmp(&a["cpu"].as_f64().unwrap_or(-1.))
            .then(a["pid"].as_u64().cmp(&b["pid"].as_u64()))
    });
    let mut selected: BTreeSet<u64> = rows
        .iter()
        .take(10)
        .filter_map(|p| p["pid"].as_u64())
        .collect();
    let mut by_memory: Vec<&Value> = rows.iter().collect();
    by_memory.sort_by_key(|p| (std::cmp::Reverse(p["memory"].as_u64()), p["pid"].as_u64()));
    selected.extend(by_memory.iter().take(10).filter_map(|p| p["pid"].as_u64()));
    rows.retain(|p| p["pid"].as_u64().is_some_and(|pid| selected.contains(&pid)));
    rows
}

pub(super) fn sample(state: &Path) -> Result<Value> {
    let host = mac::host();
    let mut errors = Vec::new();
    let cores_a = core_ticks(host)
        .map_err(|e| errors.push(e.to_string()))
        .ok();
    let before = processes()
        .map_err(|e| errors.push(e.to_string()))
        .unwrap_or_default();
    let ticks_a = match &cores_a {
        Some(cores) => total_ticks(cores),
        None => mac::ticks(host)?,
    };
    let started = Instant::now();
    std::thread::sleep(Duration::from_millis(200));
    let after = processes()
        .map_err(|e| errors.push(e.to_string()))
        .unwrap_or_default();
    let elapsed = started.elapsed().as_nanos();
    let cores_b = core_ticks(host)
        .map_err(|e| errors.push(e.to_string()))
        .ok();
    let ticks_b = match &cores_b {
        Some(cores) => total_ticks(cores),
        None => mac::ticks(host)?,
    };
    mac::remember(state, ticks_b, now() * 1000.);
    let cpu = mac::busy(ticks_a, ticks_b).ok_or("CPU sample unavailable")?;
    let mut reading = mac::reading(host, cpu)?;
    let cores = cores_a.zip(cores_b).and_then(|(a, b)| core_deltas(&a, &b));
    if cores.is_none() {
        errors.push("Per-core CPU delta unavailable".into());
    }
    let swap = swap().map_err(|e| errors.push(e.to_string())).ok();
    let (roots, status, session_coverage) = match session_roots(&before.processes, &after.processes)
    {
        Ok(result) => {
            let status = result.status().to_owned();
            let coverage = result.coverage();
            (result.roots, status, coverage)
        }
        Err(_) => {
            errors.push("Herdr session mapping unavailable".into());
            (BTreeMap::new(), "unavailable".to_owned(), Value::Null)
        }
    };
    reading["details"] = json!({"available":true,"cores":cores,"swap":swap,
        "processes":top_processes(&before.processes,&after.processes,&roots),
        "processCoverage":after.coverage("after"),"processCoverageBefore":before.coverage("before"),"sessionCoverage":session_coverage,
        "cpuDefinition":"process: 100% = one logical core; system and cores: 0–100%; memory: resident bytes",
        "sessionStatus":status,"sampleMs":round1(elapsed as f64 / 1_000_000.),"errors":errors});
    Ok(reading)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[allow(deprecated)]
    fn p(pid: u32, ppid: u32, start: u64, cpu: u64, memory: u64) -> Process {
        Process {
            pid,
            ppid,
            started: (start, 0),
            observed_ticks: unsafe { libc::mach_absolute_time() },
            cpu_ticks: cpu,
            memory,
            name: "test".into(),
        }
    }
    #[test]
    fn deltas_reject_pid_reuse_resets_and_zero_intervals() {
        let a = p(2, 1, 1, 100, 10);
        assert_eq!(
            cpu_delta(&a, &p(2, 1, 1, 200_000_100, 10), 200_000_000),
            Some(100.)
        );
        assert_eq!(cpu_delta(&a, &p(2, 1, 2, 300, 10), 200), None);
        assert_eq!(cpu_delta(&a, &p(2, 1, 1, 99, 10), 200), None);
        assert_eq!(cpu_delta(&a, &a, 0), None);
        assert_eq!(
            core_deltas(&[[10, 10, 80, 0]], &[[30, 15, 155, 0]]),
            Some(vec![25.])
        );
        assert_eq!(core_deltas(&[], &[]), None);
        assert_eq!(core_deltas(&[[1, 1, 1, 1]], &[[1, 1, 1, 1]]), None);
    }
    #[test]
    fn process_selection_preserves_both_rankings_without_duplicates() {
        let before: BTreeMap<_, _> = (2..42)
            .map(|i| (i, p(i, 1, 1, 0, i as u64 * 1024)))
            .collect();
        let after: BTreeMap<_, _> = (2..42)
            .map(|i| {
                let mut item = p(i, 1, 1, (42 - i) as u64 * 1000, i as u64 * 1024);
                item.observed_ticks = before[&i].observed_ticks + 1_000_000;
                (i, item)
            })
            .collect();
        let rows = top_processes(&before, &after, &BTreeMap::new());
        assert_eq!(rows.len(), 20);
        assert!(rows.iter().any(|r| r["pid"] == 2));
        assert!(rows.iter().any(|r| r["pid"] == 41));
        assert!(rows.iter().all(|r| r.get("session").is_none()));
        let ids: BTreeSet<_> = rows.iter().map(|r| r["pid"].as_u64()).collect();
        assert_eq!(ids.len(), rows.len());
    }
    #[test]
    fn ancestry_stops_on_cycles_missing_nodes_and_reused_pid() {
        let mut table = BTreeMap::from([(2, p(2, 1, 1, 0, 0)), (3, p(3, 2, 2, 0, 0))]);
        let roots = BTreeMap::from([(2, "session-a".to_owned())]);
        assert_eq!(session(3, &table, &table, &roots), Some("session-a".into()));
        let mut changed = table.clone();
        changed.get_mut(&2).unwrap().started = (3, 0);
        assert_eq!(session(3, &table, &changed, &roots), None);
        table.get_mut(&2).unwrap().ppid = 3;
        assert_eq!(session(3, &table, &table, &BTreeMap::new()), None);
        table.remove(&2);
        assert_eq!(session(3, &table, &table, &roots), None);
    }
    #[test]
    fn process_coverage_counts_unread_without_guessing_why() {
        let snapshot = snapshot_with(&[0, 2, 3, 4, 4], |pid| {
            [2, 4].contains(&pid).then(|| p(pid as u32, 1, 1, 0, 0))
        });
        let coverage = snapshot.coverage("after");
        assert_eq!(coverage["listed"], 4);
        assert_eq!(coverage["read"], 2);
        assert_eq!(coverage["unread"], 2);
        assert_eq!(coverage["complete"], false);
        assert_eq!(coverage["scope"], "readable_processes");
        assert_eq!(coverage["snapshot"], "after");
        assert!(coverage.get("denied").is_none());
        assert_eq!(Snapshot::default().coverage("before")["complete"], false);
        let complete = snapshot_with(&[2], |pid| Some(p(pid as u32, 1, 1, 0, 0)));
        assert_eq!(complete.coverage("after")["complete"], true);
    }
    fn identity_fixture() -> (Value, Value, Value, BTreeMap<u32, Process>) {
        let hello = json!({"core":{"id":"core-a"}});
        // Draining holders are deliberately not descendants of the new server.
        let status = json!({"core":{"id":"core-a"},"pid":2,
            "holders":[{"pid":3,"instance":"old-build","current":false}]});
        let terminals = json!({"terminals":[{"address":"t1","state":"live","pid":4,
            "created_ms":3000,"status":{"app":"codex"}}]});
        let table = BTreeMap::from([
            (2, p(2, 1, 1, 0, 0)),
            (3, p(3, 1, 2, 0, 0)),
            (4, p(4, 3, 3, 0, 0)),
            (5, p(5, 4, 4, 0, 0)),
        ]);
        (hello, status, terminals, table)
    }
    #[test]
    fn registered_draining_holders_anchor_their_terminals_to_the_same_core() {
        let (hello, status, terminals, table) = identity_fixture();
        let result = verified_roots(&hello, &status, &terminals, &table, &table, &table).unwrap();
        assert_eq!(result.verified, 1);
        assert_eq!(result.status(), "verified_pid_ancestry");
        assert_eq!(
            session(5, &table, &table, &result.roots),
            Some("Codex · t1".into())
        );
        let mismatch = json!({"core":{"id":"core-b"}});
        assert!(verified_roots(&mismatch, &status, &terminals, &table, &table, &table).is_err());
        let mut unrelated = table.clone();
        unrelated.get_mut(&4).unwrap().ppid = 1;
        let rejected = verified_roots(
            &hello, &status, &terminals, &unrelated, &unrelated, &unrelated,
        )
        .unwrap();
        assert!(rejected.roots.is_empty());
        assert_eq!(rejected.status(), "partial_pid_ancestry");
    }
    #[test]
    fn reused_server_holder_and_terminal_pids_cannot_claim_a_session() {
        let (hello, status, terminals, table) = identity_fixture();
        for pid in [2, 3] {
            let mut fresh = table.clone();
            fresh.get_mut(&pid).unwrap().started = (99, 0);
            assert!(verified_roots(&hello, &status, &terminals, &table, &table, &fresh).is_err());
        }
        let mut reused = table.clone();
        reused.get_mut(&4).unwrap().started = (99, 0);
        // Even stability in every sample does not validate an old registry PID:
        // its process birth must also match this terminal's creation/start time.
        let rejected =
            verified_roots(&hello, &status, &terminals, &reused, &reused, &reused).unwrap();
        assert!(rejected.roots.is_empty());
        assert_eq!(
            rejected.coverage(),
            json!({"listed":1,"verified":0,"unverified":1})
        );
        let mut restored = terminals.clone();
        restored["terminals"][0]["program_started_ms"] = 99000.into();
        assert_eq!(
            verified_roots(&hello, &status, &restored, &reused, &reused, &reused)
                .unwrap()
                .verified,
            1
        );
        let no_holder = json!({"core":{"id":"core-a"},"pid":2,"holders":[]});
        assert!(verified_roots(&hello, &no_holder, &terminals, &table, &table, &table).is_err());
    }
    #[test]
    fn labels_never_include_arguments_or_control_characters() {
        assert_eq!(
            name(
                &b"/bin/test\n\0"
                    .iter()
                    .map(|c| *c as libc::c_char)
                    .collect::<Vec<_>>()
            ),
            "test"
        );
        assert_eq!(
            session_label(
                &json!({"status":{"app":"codex"},"labels":{"where":"Workspace / Tab"},"argv":["secret"]}),
                "t1"
            ),
            "Codex · Workspace / Tab"
        );
        assert_eq!(
            session_label(&json!({"status":{"app":"claude-code"}}), "t2"),
            "Claude · t2"
        );
    }
    #[test]
    fn native_detail_sample_is_bounded_and_has_no_command_lines() {
        let dir = tempfile::tempdir().unwrap();
        let value = sample(&dir.path().join("cpu.json")).unwrap();
        assert!((0. ..=100.).contains(&value["cpu"].as_f64().unwrap()));
        assert!(value["details"]["cores"]
            .as_array()
            .is_some_and(|cores| !cores.is_empty()));
        assert!(value["details"]["processes"].as_array().unwrap().len() <= 20);
        assert!(value["details"]["swap"]["used"].as_u64().is_some());
        let coverage = &value["details"]["processCoverage"];
        assert_eq!(
            coverage["listed"].as_u64().unwrap(),
            coverage["read"].as_u64().unwrap() + coverage["unread"].as_u64().unwrap()
        );
        assert_eq!(coverage["scope"], "readable_processes");
        assert_eq!(coverage["snapshot"], "after");
        assert!(value["details"]["processes"]
            .as_array()
            .unwrap()
            .iter()
            .all(|row| row.get("argv").is_none()
                && row.get("cwd").is_none()
                && row.get("command").is_none()));
    }
}
