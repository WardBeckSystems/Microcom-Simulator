"""Reference run of MCOM.EXE on mcom-tui's Unicorn machine, with time frozen, for test/emu-diff.test.ts.

usage: unicorn_ref.py MCOM_TUI_DIR SPEC.json OUT_DIR

Specification (SPEC.json): {"seed": {dos name: host path}, "keys": "{WAIT 1}{ENTER}...", "run_for": seconds,
       "trace": N, "slice": count, "com1": "none" | "sim" | "sim:<options>", "key_delay": seconds}

The host loop is the one in mcomtui/__main__.py, driven by a virtual clock: every slice advances
it by 10 milliseconds (after the tick and serial poll), BIOS (Basic Input Output System) interrupt 15h waits advance it by the time asked. The TypeScript side runs the same loop
on the same clock, so both see identical input at identical instructions.
Writes OUT_DIR/slices.bin (the same 14 registers at the end of every slice), OUT_DIR/trace.bin (uint16 x 14 per instruction: the order of REGISTERS below),
screen.vram, screen.txt, serial.log, matrix.log, result.json.
"""
import datetime as _datetime
import json
import os
import shutil
import struct
import sys
import tempfile

terminal_application_folder, specification_path, output_folder = sys.argv[1:4]
sys.path.insert(0, terminal_application_folder)
specification = json.load(open(specification_path))
os.makedirs(output_folder, exist_ok=True)

T0 = 1000.0
WALL0 = _datetime.datetime(2026, 1, 2, 10, 0, 0)
FILE_TIME = (WALL0 - _datetime.datetime(1970, 1, 1)).total_seconds()   # naive local; only used via utime below


class Clock:
    seconds = T0


class FakeTime:
    @staticmethod
    def monotonic():
        return Clock.seconds

    @staticmethod
    def sleep(seconds):
        Clock.seconds += seconds

    @staticmethod
    def strftime(date_format):
        return (WALL0 + _datetime.timedelta(seconds=Clock.seconds - T0)).strftime(date_format)


class FakeDatetimeClass(_datetime.datetime):
    @classmethod
    def now(datetime_class, time_zone=None):
        return WALL0 + _datetime.timedelta(seconds=Clock.seconds - T0)


class FakeDatetimeModule:
    datetime = FakeDatetimeClass
    timedelta = _datetime.timedelta


from mcomtui import bios as bios_module, dos as dos_module, uart as uart_module, matrix_sim as sim_module  # noqa: E402
for module in (bios_module, dos_module, uart_module, sim_module):
    if hasattr(module, 'time'):
        module.time = FakeTime
    if hasattr(module, 'datetime'):
        module.datetime = FakeDatetimeModule
_fixed = dos_module._dos_time(_datetime.datetime.timestamp(WALL0))
dos_module._dos_time = lambda timestamp: _fixed

from mcomtui.__main__ import parse_keys, screen_text  # noqa: E402
from mcomtui.bios import Bios, VRAM  # noqa: E402
from mcomtui.dos import Dos, FileSystem  # noqa: E402
from mcomtui.machine import Exit, Machine  # noqa: E402
from mcomtui.matrix_sim import MatrixSim  # noqa: E402
from mcomtui.uart import Backend, TrafficLog, Uart  # noqa: E402
from unicorn import UC_HOOK_CODE  # noqa: E402

drive = tempfile.mkdtemp(prefix='mcomref-')
for name, source in specification['seed'].items():
    destination = os.path.join(drive, *name.split('\\'))
    os.makedirs(os.path.dirname(destination), exist_ok=True)
    shutil.copyfile(source, destination)
os.makedirs(os.path.join(drive, 'MICROCOM'), exist_ok=True)

logs = []
machine = Machine(lambda message: logs.append(message))
printed = bytearray()


class Printer:
    def write(self, data):
        printed.extend(data)


file_system = FileSystem(drive)
file_system.cwd = 'MICROCOM'
Dos(machine, file_system, lambda message: logs.append(message), Printer(), lambda: None)
bios = Bios(machine, lambda message: logs.append(message), Printer())
traffic = TrafficLog(os.path.join(output_folder, 'serial.log'))
open(os.path.join(output_folder, 'serial.log'), 'w').close()
traffic.f = open(os.path.join(output_folder, 'serial.log'), 'a', buffering=1)
traffic.t0 = Clock.seconds
com1 = specification.get('com1', 'none')
if com1.startswith('sim'):
    simulator_log = os.path.join(output_folder, 'matrix.log')
    open(simulator_log, 'w').close()
    first_backend = MatrixSim(com1[4:], simulator_log)
else:
    first_backend = Backend()
serial_ports = [Uart(machine, 0x3F8, 0x0C, first_backend, traffic, 'COM1'), Uart(machine, 0x2F8, 0x0B, Backend(), traffic, 'COM2')]


def serial_interrupt(interrupt_machine):
    if interrupt_machine.dx < len(serial_ports):
        serial_ports[interrupt_machine.dx].bios(interrupt_machine)
    else:
        interrupt_machine.set(ax=0x8000)


machine.int_handlers[0x14] = serial_interrupt
machine.load_mz(os.path.join(drive, 'MICROCOM', 'MCOM.EXE'), 'C:\\MICROCOM\\MCOM.EXE', specification.get('args', ''),
          {'COMSPEC': 'C:\\COMMAND.COM', 'PATH': 'C:\\;C:\\MICROCOM', 'PROMPT': '$p$g'})

trace_count = specification.get('trace', 0)
trace = open(os.path.join(output_folder, 'trace.bin'), 'wb')
state = {'n': 0, 'hook': None}
REGISTERS = ('cs', 'ip', 'ax', 'bx', 'cx', 'dx', 'si', 'di', 'bp', 'sp', 'ds', 'es', 'ss', 'flags')


def on_code(unicorn, address, size, _user_data):
    if state['n'] >= trace_count:
        return
    state['n'] += 1
    trace.write(struct.pack('<14H', *(getattr(machine, register) & 0xFFFF for register in REGISTERS)))


if trace_count:
    state['hook'] = machine.uc.hook_add(UC_HOOK_CODE, on_code)

script = parse_keys(specification.get('keys', ''))
key_delay = specification.get('key_delay', 0.05)
run_for = specification.get('run_for', 1.0)
slice_size = specification.get('slice', 200000)
next_key_at = T0
slice_log = open(os.path.join(output_folder, 'slices.bin'), 'wb')
deadline = None
slices = 0
code = None
try:
    while True:
        try:
            machine.run_slice(slice_size)
        finally:
            slice_log.write(struct.pack('<14H', *(getattr(machine, register) & 0xFFFF for register in REGISTERS)))
        slices += 1
        for _ in range(min(bios.tick(), 1)):
            for interrupt_number in (0x08, 0x1C):
                if machine.program_owns(interrupt_number):
                    machine.raise_irq(interrupt_number)
                    break
        for serial_port in serial_ports:
            serial_port.poll()
        Clock.seconds += 0.01
        now = Clock.seconds
        if script and now >= next_key_at:
            item = script.pop(0)
            if isinstance(item, tuple):
                next_key_at = now + item[1]
            else:
                bios.push_key(item)
                next_key_at = now + key_delay
        elif not script and deadline is None and now >= next_key_at:
            deadline = now + run_for
        if deadline and now > deadline:
            break
        if trace_count and state['hook'] is not None and state['n'] >= trace_count:
            machine.uc.hook_del(state['hook'])
            state['hook'] = None
except Exit as program_exit:
    code = program_exit.code
traffic.flush()
trace.close()
slice_log.close()
open(os.path.join(output_folder, 'screen.vram'), 'wb').write(machine.read(VRAM, 4000))
open(os.path.join(output_folder, 'screen.txt'), 'w').write(screen_text(machine) + '\n')
json.dump({'slices': slices, 'exit': code, 'cs': machine.cs, 'ip': machine.ip, 'traced': state['n'],
           'printed': printed.decode('latin1'), 'log': logs[-50:],
           'files': sorted(os.path.relpath(os.path.join(folder, file_name), drive).replace('/', '\\')
                           for folder, _, file_names in os.walk(drive) for file_name in file_names)},
          open(os.path.join(output_folder, 'result.json'), 'w'), indent=1)
shutil.rmtree(drive)
