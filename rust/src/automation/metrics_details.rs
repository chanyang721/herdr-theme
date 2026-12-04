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
fn processes() -> Result<BTreeMap<u32, Process>> {
    let count = unsafe { libc::proc_listallpids(std::ptr::null_mut(), 0) };
    if count <= 0 {
        return Err("Process list unavailable".into());
    }
    // Leave room for processes born during enumeration without unbounded allocation.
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
    Ok(pids
        .into_iter()
        .take(got as usize)
        .filter_map(process)
        .map(|p| (p.pid, p))
        .collect())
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

fn roots(
    value: &Value,
    before: &BTreeMap<u32, Process>,
    after: &BTreeMap<u32, Process>,
) -> BTreeMap<u32, String> {
    let mut found = BTreeMap::<u32, String>::new();
    let mut owners = BTreeMap::<u32, String>::new();
    let mut ambiguous = BTreeSet::new();
    for terminal in value["terminals"].as_array().into_iter().flatten() {
        let Some(address) = terminal["address"].as_str() else {
            continue;
        };
        if address.contains('/') || terminal["state"] != "live" {
            continue;
        }
        let label = session_label(terminal, address);
        for pid in [&terminal["pid"], &terminal["foreground"]["pid"]] {
            let Some(pid) = pid.as_u64().and_then(|p| u32::try_from(p).ok()) else {
                continue;
            };
            let (Some(a), Some(b), Some(live)) =
                (before.get(&pid), after.get(&pid), process(pid as i32))
            else {
                continue;
            };
            if !same_process(a, b) || !same_process(b, &live) {
                continue;
            }
            found.insert(pid, label.clone());
            if let Some(other) = owners.insert(pid, address.to_owned()) {
                if other != address {
                    ambiguous.insert(pid);
                }
            }
        }
    }
    for pid in ambiguous {
        found.remove(&pid);
    }
    found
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
) -> Result<BTreeMap<u32, String>> {
    let hc = which("herdr-core")
        .or_else(|| which("hc"))
        .ok_or("Herdr core executable unavailable")?;
    let mut cmd = command(&hc);
    cmd.arg("connect");
    let request =
        b"{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"terminal.list\",\"params\":{}}\n".to_vec();
    let (code, output, _) = capture_cmd_input(cmd, 2., request)?;
    if code != 0 || output.len() > 8 * 1024 * 1024 {
        return Err("Herdr session lookup unavailable".into());
    }
    let reply: Value = output
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .find(|line| line["id"] == 1)
        .ok_or("Herdr session reply unavailable")?;
    if !reply["result"]["terminals"].is_array() {
        return Err("Herdr session list unavailable".into());
    }
    Ok(roots(&reply["result"], before, after))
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
    let (roots, status) = match session_roots(&before, &after) {
        Ok(roots) => (roots, "verified_pid_ancestry"),
        Err(_) => {
            errors.push("Herdr session mapping unavailable".into());
            (BTreeMap::new(), "unavailable")
        }
    };
    reading["details"] = json!({"available":true,"cores":cores,"swap":swap,
        "processes":top_processes(&before,&after,&roots),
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
        assert!(value["details"]["processes"]
            .as_array()
            .unwrap()
            .iter()
            .all(|row| row.get("argv").is_none()
                && row.get("cwd").is_none()
                && row.get("command").is_none()));
    }
}
