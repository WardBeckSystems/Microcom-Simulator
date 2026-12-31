// Copyright (c) 2016 Tony Kuzub, contributor and maintainer (i@like.audio). Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Ward-Beck Systems is a trademark (Ward-Beck.com - Ward-Beck.ca).
//! The intercom audio: the mix table of the active venues (`mix.rs`) carried in MXL (Media eXchange Layer) flows, on the TAI (International Atomic Time) sample clock.
//!
//! - **Destinations.** Each port that the mix feeds writes a mono flow `wbs-microcom-<global_port_id>` ("MICROCOM PROD01 PNL02").
//!   The flow exists only while a route feeds it in an active venue.
//! - **Sources.** A port's audio is the flow `wbs-microcom-rx-<global_port_id>` when one exists (a panel's microphone, written by the
//!   page or a receiver). `SUB MIC` (33) and `AUX` (34) of an active venue read the Bit Spitter's descending sweep: the
//!   first Bit Spitter pair at 48 kHz that plays `sweepdown`, channel A (an active spitter first). A source is opened
//!   only when a route takes it, so `SUB MIC` and `AUX` cost nothing while they go nowhere (the default).
//! - **Plan and thread.** The plan (readers, output flows, gains) is built beside the audio, by the ticker, after it
//!   lets go of the engine lock: flows are made and opened there, never on the audio thread. It is swapped in by one
//!   pointer (`Arc`) at the top of a pass. One thread (`microcom-mix`) runs all the venues; it starts with the first
//!   destination and ends when the plan is empty. A Tap with no venue visited has no thread and no flow.
//! - **Clock.** As the router: each pass writes up to the slowest live source's head (absolute TAI sample index), or the
//!   clock when no source is live. A source more than one block behind the clock is dead (its writer stopped) and is
//!   silent; it does not hold the others up. Late passes and jumps are counted (wbs-rackio `dropouts`).
//!
//! Why (user, 2026-12-12): "the intercom is a part of the same audio mix engine". The flows are the Tap's one mix
//! engine: the router, the COMS rack, the faders and the meters read and write the same rings on the same clock. The
//! COMS rack is another module repository, so this crate does not call into it (DOCUMENTATION.md §4); both run in the
//! intercom rack's process. Why a separate file: carrying the mix in flows is one job, apart from the table
//! (`mix.rs`) and the chunks (`chunks.rs`). Tap #17, docs/ELASTIC-DSP.md §3.2 and step 7.

use serde_json::Value;
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use wbs_mxl::MxlFlow;
use wbs_rackio::{lock, Reader, MAXIMUM_BLOCK, RING_SECONDS};

/// The rate of every intercom flow, in hertz. Why: the Tap's mix engine runs at 48 kHz.
pub const RATE: u32 = 48000;
/// The pause between two passes of the mix thread. Why: the COMS rack's pace (5 milliseconds), so a talk key sounds at once.
pub const PASS: Duration = Duration::from_millis(5);
/// The time after which the ticker builds the plan again with no change, to open flows that came since.
/// Why: a panel's microphone flow or the Bit Spitter can start after the route was made.
pub const RETRY: Duration = Duration::from_secs(2);

/// Gives the flow id of the output of port `global_port_id`. Why: the pages and the router name the intercom outputs this way.
pub fn output_flow_id(global_port_id: i64) -> String {
    format!("wbs-microcom-{global_port_id}")
}

/// Gives the flow id of the input (microphone) of port `global_port_id`. Why: the writer of a panel's microphone uses this name.
pub fn receive_flow_id(global_port_id: i64) -> String {
    format!("wbs-microcom-rx-{global_port_id}")
}

/// What the engine wants carried: each destination (port, flow label, sources with gains) and the ports fed by the
/// sweep. Why: the ticker takes it from the engine under the lock (cheap) and builds the plan after the lock.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Want {
    pub destinations: Vec<(i64, String, Vec<(i64, f32)>)>,
    pub swept: Vec<i64>,
}

/// One source of the plan: a port and the flow channel that carries its audio (None: no such flow yet: silence).
pub struct Source {
    pub global_port_id: i64,
    pub flow_id: String,
    pub channel: usize,
    pub reader: Option<Reader>,
}

/// One output of the plan: a port, its flow and its sources (index into `Plan::sources`) with gains.
pub struct Output {
    pub global_port_id: i64,
    pub flow: Arc<MxlFlow>,
    pub sources: Vec<(usize, f32)>,
}

/// What the mix thread runs: built beside the audio, read by the thread. Why: docs/ELASTIC-DSP.md §3.2.
#[derive(Default)]
pub struct Plan {
    pub sources: Vec<Source>,
    pub outputs: Vec<Output>,
}

impl Plan {
    /// Gives the plan as JSON (JavaScript Object Notation) for GET /api/microcom: the outputs, and each source with its flow and whether it is open.
    /// Why: the face and the tests see which flows carry the intercom.
    pub fn json(&self) -> Value {
        serde_json::json!({
            "outs": self.outputs.iter().map(|output| output.flow.flow_id.clone()).collect::<Vec<_>>(),
            "sources": self.sources.iter().map(|source| serde_json::json!({"gid": source.global_port_id, "flow": source.flow_id, "ch": source.channel + 1, "open": source.reader.is_some()})).collect::<Vec<_>>(),
        })
    }
}

/// Gives the Bit Spitter flow and channel (0-based) that plays SWEEP DN, from GET /api/bitspitters: the first pair
/// at 48 kHz with the pattern `sweepdown`, its channel A; an active spitter before one that is off.
///
/// Why: `SUB MIC` and `AUX` subscribe to the Bit Spitter's descending sweep; this crate does not set the Bit Spitter.
pub fn sweep_of(bitspitters: &Value) -> Option<(String, usize)> {
    let list = bitspitters.get("spitters")?.as_array()?;
    let pick = |want_active: bool| {
        list.iter().filter(|spitter| spitter["sample_rate"] == RATE && (!want_active || spitter["active"].as_bool() == Some(true))).find_map(|spitter| {
            let pair = spitter["pairs"].as_array()?.iter().position(|pair| pair["pattern"] == crate::venues::SWEEP_PATTERN)?;
            let channel = 2 * pair;
            (channel < spitter["channel_count"].as_u64().unwrap_or(0) as usize).then(|| (spitter["flow_id"].as_str().unwrap_or("").to_string(), channel))
        })
    };
    pick(true).or_else(|| pick(false))
}

/// Builds the plan for `want`: one source per port that a route takes, one output per destination. `open` opens a
/// flow (None: not there, or not 48 kHz), `make` gives the output flow of a port (kept from the last plan or new).
///
/// Why: one function for the ticker and the tests. It runs beside the audio, never on the mix thread.
pub fn build(want: &Want, sweep: Option<&(String, usize)>, open: impl Fn(&str) -> Option<Reader>, mut make: impl FnMut(i64, &str) -> Arc<MxlFlow>) -> Plan {
    let mut plan_sources: Vec<Source> = Vec::new();
    let mut source_indexes: BTreeMap<i64, usize> = BTreeMap::new();
    let mut outputs = Vec::new();
    for (global_port_id, label, wanted_sources) in &want.destinations {
        let mut list = Vec::new();
        for &(source_port, gain) in wanted_sources {
            let source_index = *source_indexes.entry(source_port).or_insert_with(|| {
                let (flow_id, channel) = if want.swept.contains(&source_port) {
                    sweep.cloned().unwrap_or_default()
                } else {
                    (receive_flow_id(source_port), 0)
                };
                let reader = if flow_id.is_empty() { None } else { open(&flow_id).filter(|found_reader| found_reader.rate() == RATE && channel < found_reader.channels()) };
                plan_sources.push(Source { global_port_id: source_port, flow_id, channel, reader });
                plan_sources.len() - 1
            });
            list.push((source_index, gain));
        }
        outputs.push(Output { global_port_id: *global_port_id, flow: make(*global_port_id, label), sources: list });
    }
    Plan { sources: plan_sources, outputs }
}

/// The buffers of the mix thread, kept from pass to pass. Why: a pass does not allocate (docs/ELASTIC-DSP.md R4).
#[derive(Default)]
pub struct Scratch {
    blocks: Vec<Vec<Vec<f32>>>,
    out: Vec<f64>,
}

/// Mixes and writes one block of `frame_count` frames that starts at absolute sample `start`: reads each live source at that
/// position, sums each output's sources at their gains, writes each output at `start`. `live[i]` says if source i is
/// read (a dead source is silent).
///
/// Why: the one mix step of the intercom, for the thread and the tests.
pub fn step(plan: &Plan, live: &[bool], scratch: &mut Scratch, start: u64, frame_count: usize) {
    scratch.blocks.resize_with(plan.sources.len(), Vec::new);
    for (source_index, source) in plan.sources.iter().enumerate() {
        match (&source.reader, live.get(source_index).copied().unwrap_or(false)) {
            (Some(reader), true) => reader.read_into((start % reader.ring_length().max(1) as u64) as usize, frame_count, &mut scratch.blocks[source_index]),
            _ => scratch.blocks[source_index].clear(),
        }
    }
    for output in &plan.outputs {
        scratch.out.clear();
        scratch.out.resize(frame_count, 0.0);
        for &(source_index, gain) in &output.sources {
            let Some(samples) = scratch.blocks[source_index].get(plan.sources[source_index].channel) else { continue };
            for (mixed, sample) in scratch.out.iter_mut().zip(samples) {
                *mixed += f64::from(*sample * gain);
            }
        }
        wbs_mxl::write_planar_at(&output.flow, start, std::slice::from_ref(&scratch.out));
    }
}

/// Gives the absolute sample index (TAI, 48 kHz) of a reader's head, or None when it has none or is more than one
/// block behind the clock (its writer stopped).
///
/// Why: as the router (apps/router worker.rs), the ring position is the time; a dead source must not hold the mix.
fn absolute_head(now_absolute: u64, reader: &Reader) -> Option<u64> {
    let ring_length = reader.ring_length().max(1) as u64;
    let head = reader.head()? as u64;
    let behind = (now_absolute % ring_length + ring_length - head) % ring_length;
    if behind > ring_length / 2 {
        return Some(now_absolute); // a head ahead of the clock counts as now
    }
    (behind <= MAXIMUM_BLOCK as u64).then(|| now_absolute - behind)
}

/// The plan that the mix thread runs. Why: the ticker swaps it; the thread clones the `Arc` once per pass.
fn plan_slot() -> &'static Mutex<Arc<Plan>> {
    static PLAN_SLOT: OnceLock<Mutex<Arc<Plan>>> = OnceLock::new();
    PLAN_SLOT.get_or_init(|| Mutex::new(Arc::new(Plan::default())))
}

/// True while the mix thread runs. Why: one thread at most; it starts with the first output and ends with the last.
static RUNNING: AtomicBool = AtomicBool::new(false);

/// The ticker's side: the last want built, when, the sweep it found and the output flows by port.
#[derive(Default)]
struct Builder {
    last: Option<Want>,
    at: Option<Instant>,
    flows: BTreeMap<i64, Arc<MxlFlow>>,
}

/// Gives the plan as JSON (outputs and sources). Why: GET /api/microcom shows it beside the chunks.
pub fn status() -> Value {
    lock(plan_slot()).json()
}

/// Builds the plan for `want` and swaps it in, then starts the mix thread when the plan has an output. It does
/// nothing when `want` is the last one and `RETRY` has not passed (or the plan is empty). Flows of ports no longer fed
/// are closed and unregistered.
///
/// Why: the ticker calls it after each tick, outside the engine lock: making a flow (files, maps) must not hold the
/// engine, and never runs on the mix thread (docs/ELASTIC-DSP.md R1).
pub fn publish(want: &Want) {
    static BUILDER: OnceLock<Mutex<Builder>> = OnceLock::new();
    let mut builder = lock(BUILDER.get_or_init(Mutex::default));
    let same = builder.last.as_ref() == Some(want);
    if same && (want.destinations.is_empty() || builder.at.is_some_and(|built_at| built_at.elapsed() < RETRY)) {
        return;
    }
    let swept = want.destinations.iter().any(|(_, _, sources)| sources.iter().any(|(source_port, _)| want.swept.contains(source_port)));
    let sweep = if swept { sweep_from_tap() } else { None };
    let mut kept = std::mem::take(&mut builder.flows);
    let mut flows = BTreeMap::new();
    let plan = build(want, sweep.as_ref(), Reader::open, |global_port_id, label| {
        let flow = kept.remove(&global_port_id).unwrap_or_else(|| {
            let engine = wbs_mxl::engine();
            let flow = Arc::new(MxlFlow::new(&engine.shared_memory_base_folder(), &engine.domain_id(), &output_flow_id(global_port_id), label, RATE, 1, RATE as usize * RING_SECONDS, 256, "microcom"));
            wbs_mxl::register_flow(flow.clone());
            flow
        });
        flows.insert(global_port_id, flow.clone());
        flow
    });
    for flow in kept.values() {
        wbs_mxl::unregister_flow(&flow.flow_id);
        flow.close();
    }
    if !same {
        wbs_log::information("microcom", &format!("intercom mix: {} output(s), {} source(s) ({} open)", plan.outputs.len(), plan.sources.len(), plan.sources.iter().filter(|sources| sources.reader.is_some()).count()));
    }
    let any = !plan.outputs.is_empty();
    *lock(plan_slot()) = Arc::new(plan);
    builder.flows = flows;
    builder.last = Some(want.clone());
    builder.at = Some(Instant::now());
    drop(builder);
    if any
        && RUNNING.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).is_ok()
        && std::thread::Builder::new().name("microcom-mix".into()).spawn(run).is_err()
    {
        RUNNING.store(false, Ordering::Release);
    }
}

/// Gives the signal path of an intercom output flow (wbs_plugin::path) from the plan that the mix thread runs now.
///
/// Why (user, 2026-12-19): "contract that all modules and DSP (Digital Signal Processing) use the SDP (Session Description Protocol) addition mechanism to show flow and
/// construction of flow. A mix and a sub and a sub group should update the sdp and the signalling as things are added
/// and taken from the busses." The AES67 transmitters re-read the path and re-announce the SDP when it changes, so a
/// hop read from the live plan is the signalling. `hop_in` does the work on a plan; the tests give their own.
pub fn hop(flow: &str) -> Option<wbs_plugin::path::Hop> {
    // Why the test first: the signal map asks each lookup for every flow of the Tap. Every output starts with
    // wbs-microcom- (the microphone flows wbs-microcom-rx- are not written here).
    if !flow.starts_with("wbs-microcom-") || flow.starts_with("wbs-microcom-rx-") {
        return None;
    }
    let plan = lock(plan_slot()).clone();
    hop_in(&plan, flow)
}

/// Gives the hop of output flow `flow` from `plan`: each source flow that is summed into it now (an open flow) as an
/// input, then one step that names the group and each talker with its gain; a routed talker with no flow yet is named
/// as waiting. Idle when no talker's flow is open (the output carries silence by design). None when the plan does not
/// write `flow` (no route feeds that port: the flow is closed).
///
/// Why: `hop` gives it the plan now. The tests give their own plan, so a talker joining and leaving shows in the hop.
pub fn hop_in(plan: &Plan, flow: &str) -> Option<wbs_plugin::path::Hop> {
    use wbs_plugin::path::Hop;
    let out = plan.outputs.iter().find(|output| output.flow.flow_id == flow)?;
    let mut hop = Hop::new();
    let (mut talk, mut wait) = (Vec::new(), Vec::new());
    for &(source_index, gain) in &out.sources {
        let source = &plan.sources[source_index];
        let decibels = if gain > 0.0 { format!("{:+.1} dB", 20.0 * gain.log10()) } else { "off".to_string() };
        if source.reader.is_some() {
            hop = hop.flow(source.flow_id.clone());
            talk.push(format!("port {} ({} ch {}) at {decibels}", source.global_port_id, source.flow_id, source.channel + 1));
        } else {
            wait.push(format!("port {} ({})", source.global_port_id, if source.flow_id.is_empty() { "no sweep found" } else { &source.flow_id }));
        }
    }
    let name = if out.flow.label.is_empty() { format!("port {}", out.global_port_id) } else { out.flow.label.clone() };
    let mut what = match talk.len() {
        0 => format!("{name}: intercom mix of no talker (silence)"),
        talker_count => format!("{name}: intercom mix of {talker_count} talker{}: {}", if talker_count == 1 { "" } else { "s" }, talk.join(" + ")),
    };
    if !wait.is_empty() {
        what.push_str(&format!("; routed, no audio yet: {}", wait.join(", ")));
    }
    let hop = hop.step(what);
    Some(if talk.is_empty() { hop.idle() } else { hop })
}

/// Asks the Tap's Bit Spitter for the flow that plays SWEEP DN (GET /api/bitspitters, through the plugin registry:
/// another rack's process answers it in racks mode). Why: the Bit Spitter is another plugin; no import.
fn sweep_from_tap() -> Option<(String, usize)> {
    let Some(Ok(wbs_plugin::reply::Reply::Json(_, body))) = wbs_plugin::route_get("/api/bitspitters", "") else { return None };
    sweep_of(&serde_json::from_slice(&body).ok()?)
}

/// The mix thread: each `PASS` it takes the plan, finds the live sources and the end of the block, and mixes up to it.
/// It ends when the plan has no output.
///
/// Why: one thread for every active venue (not one per venue), on the TAI sample clock as the router.
fn run() {
    // Real-time first: a loop of 1 millisecond must not wait behind the load (Ward-Beck-Audio-Tap#34).
    let _ = wbs_rackio::real_time::promote(wbs_rackio::real_time::PRIORITY);
    let dropouts = wbs_rackio::dropouts::counter("microcom-mix");
    let mut scratch = Scratch::default();
    let mut next = 0u64;
    let mut live: Vec<bool> = Vec::new();
    loop {
        std::thread::sleep(PASS);
        dropouts.tick(Duration::from_millis(50));
        if wbs_rackio::demand::wait_awake() {
            dropouts.rest();
            next = 0;
        }
        let plan = lock(plan_slot()).clone();
        if plan.outputs.is_empty() {
            RUNNING.store(false, Ordering::Release);
            // A plan published while this thread was ending: carry on, else end.
            if lock(plan_slot()).outputs.is_empty() || RUNNING.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).is_err() {
                return;
            }
            continue;
        }
        let now_absolute = ((wbs_common::current_tai_nanoseconds() as u128 * RATE as u128) / 1_000_000_000u128) as u64;
        live.clear();
        let mut end = now_absolute;
        for source in &plan.sources {
            let head = source.reader.as_ref().and_then(|reader| absolute_head(now_absolute, reader));
            live.push(head.is_some());
            if let Some(head) = head {
                end = end.min(head);
            }
        }
        if next == 0 || next > end || end - next > MAXIMUM_BLOCK as u64 {
            if next != 0 && next < end {
                dropouts.jump(None);
            }
            next = end;
            continue;
        }
        let frame_count = (end - next) as usize;
        if frame_count == 0 {
            continue;
        }
        step(&plan, &live, &mut scratch, next, frame_count);
        next = end;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// Gives a flow in a temporary folder, born, not on the clock. Why: the tests must not touch /dev/shm/mxl of the live Tap.
    fn flow(base: &str, id: &str) -> Arc<MxlFlow> {
        let flow = Arc::new(MxlFlow::new(base, "dom", id, id, RATE, 1, 4800, 256, "test"));
        flow.set_clock_locked(false);
        flow.birth();
        flow
    }

    #[test]
    fn a_crosspoint_moves_a_tone_into_the_destination_flow_in_one_block() {
        let base = std::env::temp_dir().join(format!("wbs-microcom-audio-{}", std::process::id())).to_string_lossy().into_owned();
        let _ = std::fs::remove_dir_all(&base);
        let microphone = flow(&base, &receive_flow_id(1));
        let tone: Vec<f64> = (0..240).map(|index| (index as f64 * 0.1).sin() * 0.5).collect();
        wbs_mxl::write_planar_at(&microphone, 1000, std::slice::from_ref(&tone));
        let want = Want { destinations: vec![(2, "MICROCOM PROD01 PNL02".into(), vec![(1, 0.5)])], swept: vec![] };
        let out = flow(&base, &output_flow_id(2));
        let output_copy = out.clone();
        let plan = build(&want, None, |id| (id == receive_flow_id(1)).then(|| Reader::Own(microphone.clone())), move |_, _| output_copy.clone());
        assert_eq!(plan.json()["sources"], json!([{"gid": 1, "flow": "wbs-microcom-rx-1", "ch": 1, "open": true}]));
        let mut scratch = Scratch::default();
        step(&plan, &[true], &mut scratch, 1000, 240);
        let got = out.read_planar(1000, 240);
        for (got_sample, tone_sample) in got[0].iter().zip(&tone) {
            assert!((*got_sample as f64 - tone_sample * 0.5).abs() < 1e-6);
        }
        // A dead source is silent, and the block is still written.
        step(&plan, &[false], &mut scratch, 1240, 240);
        assert!(out.read_planar(1240, 240)[0].iter().all(|sample| *sample == 0.0));
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn sub_microphone_and_auxiliary_read_the_sweep_only_when_routed() {
        let want = Want { destinations: vec![(2, "x".into(), vec![(33, 1.0)])], swept: vec![33, 34] };
        let sweep = ("wbs-flow-bit-spitter-2".to_string(), 0);
        let mut made = Vec::new();
        let plan = build(&want, Some(&sweep), |_| None, |port, _| {
            made.push(port);
            Arc::new(MxlFlow::new("/nonexistent-wbs-test", "dom", &output_flow_id(port), "x", RATE, 1, 480, 256, "test"))
        });
        assert_eq!(plan.sources.len(), 1, "AUX goes nowhere: not opened");
        assert_eq!((plan.sources[0].global_port_id, plan.sources[0].flow_id.as_str()), (33, "wbs-flow-bit-spitter-2"));
        assert_eq!(made, vec![2]);
        let none = build(&Want { destinations: vec![], swept: vec![33, 34] }, Some(&sweep), |_| None, |_, _| unreachable!());
        assert!(none.sources.is_empty() && none.outputs.is_empty(), "no route: no flow, no reader");
    }

    /// Gives a plan for `want` whose flows `open` lists are open (a reader on a temporary flow), outputs not on disk.
    /// Why: the hop tests build the plan as the ticker does, from a want.
    fn plan_of(base: &str, want: &Want, open: &[i64]) -> Plan {
        build(want, None, |id| open.iter().any(|port| receive_flow_id(*port) == id).then(|| Reader::Own(flow(base, id))), |port, label| {
            Arc::new(MxlFlow::new("/nonexistent-wbs-test", "dom", &output_flow_id(port), label, RATE, 1, 480, 256, "test"))
        })
    }

    #[test]
    fn the_hop_follows_talkers_joining_and_leaving_the_group() {
        let base = std::env::temp_dir().join(format!("wbs-microcom-hop-{}", std::process::id())).to_string_lossy().into_owned();
        let _ = std::fs::remove_dir_all(&base);
        let one = Want { destinations: vec![(2, "MICROCOM PROD01 PNL02".into(), vec![(1, 1.0)])], swept: vec![] };
        let written_hop = hop_in(&plan_of(&base, &one, &[1, 3]), &output_flow_id(2)).expect("the group is written");
        assert_eq!(written_hop.inputs, vec![wbs_plugin::path::Input::Flow(receive_flow_id(1))]);
        assert!(!written_hop.idle);
        // A second talker joins the group: its flow is an input, the step names both.
        let two = Want { destinations: vec![(2, "MICROCOM PROD01 PNL02".into(), vec![(1, 1.0), (3, 0.5)])], swept: vec![] };
        let written_hop = hop_in(&plan_of(&base, &two, &[1, 3]), &output_flow_id(2)).unwrap();
        assert_eq!(written_hop.inputs, vec![wbs_plugin::path::Input::Flow(receive_flow_id(1)), wbs_plugin::path::Input::Flow(receive_flow_id(3))]);
        assert_eq!(written_hop.steps, vec!["MICROCOM PROD01 PNL02: intercom mix of 2 talkers: port 1 (wbs-microcom-rx-1 ch 1) at +0.0 dB + port 3 (wbs-microcom-rx-3 ch 1) at -6.0 dB".to_string()]);
        // The first leaves: it is gone from the hop.
        let left = Want { destinations: vec![(2, "MICROCOM PROD01 PNL02".into(), vec![(3, 0.5)])], swept: vec![] };
        let written_hop = hop_in(&plan_of(&base, &left, &[1, 3]), &output_flow_id(2)).unwrap();
        assert_eq!(written_hop.inputs, vec![wbs_plugin::path::Input::Flow(receive_flow_id(3))]);
        assert!(!written_hop.steps[0].contains("port 1 "));
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn a_group_with_no_talker_is_idle_and_an_unrouted_port_has_no_hop() {
        let base = std::env::temp_dir().join(format!("wbs-microcom-hop-idle-{}", std::process::id())).to_string_lossy().into_owned();
        let _ = std::fs::remove_dir_all(&base);
        // Routed, but no microphone flow yet: nothing summed, idle, the talker named as waiting.
        let want = Want { destinations: vec![(2, "MICROCOM PROD01 PNL02".into(), vec![(1, 1.0)])], swept: vec![] };
        let written_hop = hop_in(&plan_of(&base, &want, &[]), &output_flow_id(2)).unwrap();
        assert!(written_hop.idle && written_hop.inputs.is_empty());
        assert_eq!(written_hop.steps, vec!["MICROCOM PROD01 PNL02: intercom mix of no talker (silence); routed, no audio yet: port 1 (wbs-microcom-rx-1)".to_string()]);
        // No member at all: the plan does not write the flow, so no hop (the flow is closed); other flows: None.
        let none = plan_of(&base, &Want::default(), &[]);
        assert!(hop_in(&none, &output_flow_id(2)).is_none());
        assert!(hop("wbs-faders-ins-1").is_none() && hop(&receive_flow_id(1)).is_none());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn the_sweep_is_the_first_sweepdown_pair_an_active_spitter_first() {
        let spitter = |id: &str, active: bool, patterns: &[&str], channel: usize| {
            json!({"flow_id": id, "active": active, "sample_rate": 48000, "channel_count": channel,
                   "pairs": patterns.iter().map(|pattern| json!({"pattern": pattern})).collect::<Vec<_>>()})
        };
        let list = json!({"spitters": [spitter("a", false, &["sweepdown"], 1), spitter("b", true, &["tone", "sweepdown"], 4)]});
        assert_eq!(sweep_of(&list), Some(("b".to_string(), 2)));
        let list = json!({"spitters": [spitter("a", false, &["sweep", "sweepdown"], 4)]});
        assert_eq!(sweep_of(&list), Some(("a".to_string(), 2)), "none active: the first that has it");
        assert_eq!(sweep_of(&json!({"spitters": [spitter("a", true, &["sweep"], 2)]})), None);
    }
}
