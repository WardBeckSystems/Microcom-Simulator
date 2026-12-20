/**
 * The real-mode x86 interpreter: the 8086 instruction set plus the 186/286 real-mode additions (`PUSH imm`,
 * `IMUL imm`, shifts by an immediate count, `ENTER`/`LEAVE`, `PUSHA`/`POPA`, `BOUND`, `INS`/`OUTS`).
 *
 * - It acts as the Unicorn (`QEMU`, the Quick Emulator) CPU (Central Processing Unit) that mcom-tui uses. Thus the
 *   test can compare the two, instruction by instruction (test/emu-diff.test.ts).
 * - It has the 386-style details: `PUSH SP` pushes the old stack pointer, shift counts are masked to 5 bits, flags
 *   bits 12-14 are writable and bit 15 is clear.
 * - It has the `QEMU` choice for the flags that the Intel manual does not define: auxiliary carry [`AF`] = 0 after
 *   logic operations, shifts and `MUL`; `DIV` does not change the flags.
 * - Interrupts work as a Unicorn `INTR` hook. `INT n` (and processor exceptions) do not go to the vector by
 *   themselves. They call onInterrupt(number) with the instruction pointer [`IP`] after the instruction (at it, for
 *   a fault). The host decides: it does the service itself or it enters the program's vector.
 *
 * Datasheet names: the code spells the registers and flags out in full; each declaration gives the Intel name in
 * brackets ([`AX`], [`CF`]) so the code can be read against the manual.
 *
 * Why a separate file: the instruction set is one job. `machine.ts` puts the personal computer around it.
 */

/** The flags bits [`FLAGS`]. */
export const CARRY_FLAG = 0x0001;              // [`CF`]
export const PARITY_FLAG = 0x0004;             // [`PF`]
export const AUXILIARY_CARRY_FLAG = 0x0010;    // [`AF`]
export const ZERO_FLAG = 0x0040;               // [`ZF`]
export const SIGN_FLAG = 0x0080;               // [`SF`]
export const TRAP_FLAG = 0x0100;               // [`TF`]
export const INTERRUPT_FLAG = 0x0200;          // [`IF`]
export const DIRECTION_FLAG = 0x0400;          // [`DF`]
export const OVERFLOW_FLAG = 0x0800;           // [`OF`]
/** The flags bits that `POPF` can write: `CF PF AF ZF SF TF IF DF OF IOPL NT`. */
const FLAGS_WRITABLE = 0x7FD5;

/** The indices of the 16-bit registers (in the order of the addressing byte [`ModRM`]). */
export const ACCUMULATOR = 0;                  // [`AX`]
export const COUNTER = 1;                      // [`CX`]
export const DATA_REGISTER = 2;                // [`DX`]
export const BASE_REGISTER = 3;                // [`BX`]
export const STACK_POINTER = 4;                // [`SP`]
export const BASE_POINTER = 5;                 // [`BP`]
export const SOURCE_INDEX = 6;                 // [`SI`]
export const DESTINATION_INDEX = 7;            // [`DI`]
/** The indices of the segment registers. */
export const EXTRA_SEGMENT = 0;                // [`ES`]
export const CODE_SEGMENT = 1;                 // [`CS`]
export const STACK_SEGMENT = 2;                // [`SS`]
export const DATA_SEGMENT = 3;                 // [`DS`]

/** The size of memory: 1 megabyte + 64 kilobytes (the high memory area [`HMA`]). */
export const MEMORY_SIZE = 0x110000;

/** Byte -> the parity flag when the byte has even parity. */
const PARITY = new Uint8Array(256);
for (let byteValue = 0; byteValue < 256; byteValue++) {
  let remainingBits = byteValue, parity = 1;
  while (remainingBits) { parity ^= remainingBits & 1; remainingBits >>= 1; }
  PARITY[byteValue] = parity ? PARITY_FLAG : 0;
}

/** Thrown for an opcode that the interpreter does not have. */
export class CpuFault extends Error {}

/** The processor: registers, memory and the interpreter. */
export class Cpu {
  readonly memory = new Uint8Array(MEMORY_SIZE + 16);
  /** The eight 16-bit registers, indexed by ACCUMULATOR to DESTINATION_INDEX. */
  readonly registers = new Uint16Array(8);
  /** The four segment registers, indexed by EXTRA_SEGMENT to DATA_SEGMENT. */
  readonly segments = new Uint16Array(4);
  /** The instruction pointer [`IP`]. */
  instructionPointer = 0;
  flags = 0x0002;
  /** The number of instructions done (each repeat [`REP`] iteration counts as one, as the code hook of Unicorn). */
  instructionCount = 0;
  /** A host callback sets it to end run() after the current instruction (`emu_stop` of Unicorn). */
  stopRequested = false;

  /** Called for `INT n` and processor exceptions. */
  onInterrupt: (interruptNumber: number) => void = () => {};
  /** Called for `IN`. */
  portIn: (port: number, size: 1 | 2) => number = () => 0xFF;
  /** Called for `OUT`. */
  portOut: (port: number, size: 1 | 2, value: number) => void = () => {};
  /** Optional: called before each instruction (for traces). */
  onStep: ((cpu: Cpu) => void) | null = null;

  // The decode state of the current instruction.
  private segmentOverride = -1;
  private repeatPrefix = 0;      // 0, 0xF2 (`REPNE`), 0xF3 (`REP`/`REPE`).
  private startInstructionPointer = 0;
  // The three fields of the addressing byte [`ModRM`].
  private addressingMode = 0;    // [`mod`]
  private registerField = 0;     // [`reg`]
  private operandField = 0;      // [`r/m`]
  private effectiveSegment = 0; private effectiveOffset = 0;

  // ---- Memory ------------------------------------------------------------------------------
  /** Reads or writes memory by linear address. Addresses past MEMORY_SIZE read 0. */
  readByte(address: number): number { return address < MEMORY_SIZE ? this.memory[address] : 0; }
  readWord(address: number): number { return this.readByte(address) | (this.readByte(address + 1) << 8); }
  writeByte(address: number, value: number) { if (address < MEMORY_SIZE) this.memory[address] = value; }
  writeWord(address: number, value: number) {
    this.writeByte(address, value & 0xFF); this.writeByte(address + 1, (value >> 8) & 0xFF);
  }

  /** Gives the 8-bit register registerIndex (`AL, CL, DL, BL, AH, CH, DH, BH`). */
  get8(registerIndex: number): number {
    return registerIndex < 4 ? this.registers[registerIndex] & 0xFF : this.registers[registerIndex - 4] >> 8;
  }
  /** Sets the 8-bit register registerIndex. */
  set8(registerIndex: number, value: number) {
    if (registerIndex < 4) this.registers[registerIndex] = (this.registers[registerIndex] & 0xFF00) | (value & 0xFF);
    else this.registers[registerIndex - 4] = (this.registers[registerIndex - 4] & 0x00FF) | ((value & 0xFF) << 8);
  }

  /** Reads the next byte at the code segment and instruction pointer [`CS:IP`]. */
  private fetchByte(): number {
    const value = this.readByte(this.segments[CODE_SEGMENT] * 16 + this.instructionPointer);
    this.instructionPointer = (this.instructionPointer + 1) & 0xFFFF;
    return value;
  }
  /** Reads the next word at [`CS:IP`]. */
  private fetchWord(): number { const lowByte = this.fetchByte(); return lowByte | (this.fetchByte() << 8); }
  /** Reads the next byte at [`CS:IP`] as a signed number. */
  private fetchSignedByte(): number { const value = this.fetchByte(); return value & 0x80 ? value - 0x100 : value; }

  /** Pushes a word. */
  push(value: number) {
    this.registers[STACK_POINTER] = (this.registers[STACK_POINTER] - 2) & 0xFFFF;
    this.writeWord(this.segments[STACK_SEGMENT] * 16 + this.registers[STACK_POINTER], value);
  }
  /** Pops a word. */
  pop(): number {
    const value = this.readWord(this.segments[STACK_SEGMENT] * 16 + this.registers[STACK_POINTER]);
    this.registers[STACK_POINTER] = (this.registers[STACK_POINTER] + 2) & 0xFFFF;
    return value;
  }

  /** Sets or clears a flag. */
  setFlag(mask: number, on: boolean) { this.flags = on ? this.flags | mask : this.flags & ~mask; }
  /** Writes the flags as `POPF` does. */
  writeFlags(value: number) { this.flags = (value & FLAGS_WRITABLE) | 0x0002; }

  // ---- The addressing byte [`ModRM`] -------------------------------------------------------------
  /** Decodes the addressing byte and the effective address. */
  private decodeAddressing() {
    const addressingByte = this.fetchByte();
    this.addressingMode = addressingByte >> 6;
    this.registerField = (addressingByte >> 3) & 7;
    this.operandField = addressingByte & 7;
    if (this.addressingMode === 3) return;
    const registers = this.registers;
    let offset = 0, segment = DATA_SEGMENT;
    switch (this.operandField) {
      case 0: offset = registers[BASE_REGISTER] + registers[SOURCE_INDEX]; break;
      case 1: offset = registers[BASE_REGISTER] + registers[DESTINATION_INDEX]; break;
      case 2: offset = registers[BASE_POINTER] + registers[SOURCE_INDEX]; segment = STACK_SEGMENT; break;
      case 3: offset = registers[BASE_POINTER] + registers[DESTINATION_INDEX]; segment = STACK_SEGMENT; break;
      case 4: offset = registers[SOURCE_INDEX]; break;
      case 5: offset = registers[DESTINATION_INDEX]; break;
      case 6:
        if (this.addressingMode === 0) offset = this.fetchWord();
        else { offset = registers[BASE_POINTER]; segment = STACK_SEGMENT; }
        break;
      case 7: offset = registers[BASE_REGISTER]; break;
    }
    if (this.addressingMode === 1) offset += this.fetchSignedByte();
    else if (this.addressingMode === 2) offset += this.fetchWord();
    this.effectiveOffset = offset & 0xFFFF;
    this.effectiveSegment = this.segmentOverride >= 0 ? this.segmentOverride : segment;
  }
  /** Gives the linear effective address. */
  private effectiveAddress(): number { return this.segments[this.effectiveSegment] * 16 + this.effectiveOffset; }
  /** Reads or writes the register-or-memory operand [`r/m`] or the register operand [`reg`] (8 or 16 bits). */
  private readOperandByte(): number {
    return this.addressingMode === 3 ? this.get8(this.operandField) : this.readByte(this.effectiveAddress());
  }
  private readOperandWord(): number {
    return this.addressingMode === 3 ? this.registers[this.operandField] : this.readWord(this.effectiveAddress());
  }
  private writeOperandByte(value: number) {
    if (this.addressingMode === 3) this.set8(this.operandField, value); else this.writeByte(this.effectiveAddress(), value);
  }
  private writeOperandWord(value: number) {
    if (this.addressingMode === 3) this.registers[this.operandField] = value;
    else this.writeWord(this.effectiveAddress(), value);
  }
  private readOperand(isWord: boolean) { return isWord ? this.readOperandWord() : this.readOperandByte(); }
  private writeOperand(isWord: boolean, value: number) {
    if (isWord) this.writeOperandWord(value); else this.writeOperandByte(value);
  }
  private readRegisterOperand(isWord: boolean) {
    return isWord ? this.registers[this.registerField] : this.get8(this.registerField);
  }
  private writeRegisterOperand(isWord: boolean, value: number) {
    if (isWord) this.registers[this.registerField] = value & 0xFFFF; else this.set8(this.registerField, value);
  }
  /** Gives the data segment base (the data segment, or the override). */
  private dataSegmentBase(): number {
    return this.segments[this.segmentOverride >= 0 ? this.segmentOverride : DATA_SEGMENT];
  }

  // ---- Flags and the arithmetic logic unit -------------------------------------------------------
  /** Gives the sign, zero and parity flags of a result. */
  private signZeroParity(result: number, bits: number): number {
    const mask = bits === 8 ? 0xFF : 0xFFFF;
    result &= mask;
    return (result === 0 ? ZERO_FLAG : 0) | (result & (bits === 8 ? 0x80 : 0x8000) ? SIGN_FLAG : 0) |
      PARITY[result & 0xFF];
  }
  /** Sets the arithmetic flags. */
  private setArithmeticFlags(flagBits: number) {
    this.flags = (this.flags & ~(CARRY_FLAG | PARITY_FLAG | AUXILIARY_CARRY_FLAG | ZERO_FLAG | SIGN_FLAG | OVERFLOW_FLAG)) |
      flagBits;
  }

  /** Adds with carry `carry` and sets the flags. */
  private add(left: number, right: number, carry: number, bits: number): number {
    const mask = bits === 8 ? 0xFF : 0xFFFF, sign = bits === 8 ? 0x80 : 0x8000;
    const fullResult = left + right + carry;
    const result = fullResult & mask;
    this.setArithmeticFlags((fullResult > mask ? CARRY_FLAG : 0) | ((left ^ right ^ result) & AUXILIARY_CARRY_FLAG) |
      this.signZeroParity(result, bits) | ((left ^ result) & (right ^ result) & sign ? OVERFLOW_FLAG : 0));
    return result;
  }
  /** Subtracts with borrow `borrow` and sets the flags. */
  private subtract(left: number, right: number, borrow: number, bits: number): number {
    const mask = bits === 8 ? 0xFF : 0xFFFF, sign = bits === 8 ? 0x80 : 0x8000;
    const fullResult = left - right - borrow;
    const result = fullResult & mask;
    this.setArithmeticFlags((fullResult < 0 ? CARRY_FLAG : 0) | ((left ^ right ^ result) & AUXILIARY_CARRY_FLAG) |
      this.signZeroParity(result, bits) | ((left ^ right) & (left ^ result) & sign ? OVERFLOW_FLAG : 0));
    return result;
  }
  /** Sets the flags of a logic result (carry, overflow and auxiliary carry all 0). */
  private logic(result: number, bits: number): number {
    this.setArithmeticFlags(this.signZeroParity(result, bits));
    return result & (bits === 8 ? 0xFF : 0xFFFF);
  }
  /** Does arithmetic logic operation `operation` (`ADD OR ADC SBB AND SUB XOR CMP`). */
  private arithmeticLogic(operation: number, left: number, right: number, bits: number): number {
    switch (operation) {
      case 0: return this.add(left, right, 0, bits);
      case 1: return this.logic(left | right, bits);
      case 2: return this.add(left, right, this.flags & CARRY_FLAG, bits);
      case 3: return this.subtract(left, right, this.flags & CARRY_FLAG, bits);
      case 4: return this.logic(left & right, bits);
      case 5: return this.subtract(left, right, 0, bits);
      case 6: return this.logic(left ^ right, bits);
      default: this.subtract(left, right, 0, bits); return left;      // `CMP`.
    }
  }
  /** Increments or decrements; the carry flag does not change. */
  private incrementOrDecrement(operand: number, bits: number, direction: number): number {
    const carryBefore = this.flags & CARRY_FLAG;
    const result = direction > 0 ? this.add(operand, 1, 0, bits) : this.subtract(operand, 1, 0, bits);
    this.flags = (this.flags & ~CARRY_FLAG) | carryBefore;
    return result;
  }

  /** Does the shift and rotate group (`C0/C1/D0-D3`): operation = the register field [`reg`] of the addressing byte. */
  private shift(operation: number, operand: number, count: number, bits: number): number {
    count &= 0x1F;
    if (count === 0) return operand;
    const mask = bits === 8 ? 0xFF : 0xFFFF, topBit = bits - 1;
    const mostSignificantBit = (value: number) => (value >> topBit) & 1;
    let result = operand, carryOut: number, overflow: number;
    switch (operation) {
      case 0: case 1: {                                   // `ROL`, `ROR`
        const rotateCount = count % bits;
        result = rotateCount === 0 ? operand : (operation === 0
          ? ((operand << rotateCount) | (operand >> (bits - rotateCount)))
          : ((operand >> rotateCount) | (operand << (bits - rotateCount)))) & mask;
        if (operation === 0) { carryOut = result & 1; overflow = carryOut ^ mostSignificantBit(result); }
        else { carryOut = mostSignificantBit(result); overflow = mostSignificantBit(result) ^ ((result >> (topBit - 1)) & 1); }
        this.flags = (this.flags & ~(CARRY_FLAG | OVERFLOW_FLAG)) | (carryOut ? CARRY_FLAG : 0) | (overflow ? OVERFLOW_FLAG : 0);
        return result;
      }
      case 2: case 3: {                                   // `RCL`, `RCR`
        const rotateCount = count % (bits + 1);
        if (rotateCount === 0) return operand;
        let carry = this.flags & CARRY_FLAG;
        for (let rotation = 0; rotation < rotateCount; rotation++) {
          if (operation === 2) { const bitOut = mostSignificantBit(result); result = ((result << 1) | carry) & mask; carry = bitOut; }
          else { const bitOut = result & 1; result = (result >> 1) | (carry << topBit); carry = bitOut; }
        }
        overflow = mostSignificantBit(operand ^ result);
        this.flags = (this.flags & ~(CARRY_FLAG | OVERFLOW_FLAG)) | (carry ? CARRY_FLAG : 0) | (overflow ? OVERFLOW_FLAG : 0);
        return result;
      }
      case 4: case 6: {                                   // `SHL`/`SAL`
        const beforeLastShift = count - 1 < bits ? (operand << (count - 1)) & mask : 0;
        result = (beforeLastShift << 1) & mask;
        carryOut = mostSignificantBit(beforeLastShift);
        overflow = mostSignificantBit(beforeLastShift ^ result);
        break;
      }
      case 5: {                                           // `SHR`
        const beforeLastShift = count - 1 < 32 ? operand >>> (count - 1) : 0;
        result = (beforeLastShift >> 1) & mask;
        carryOut = beforeLastShift & 1;
        overflow = mostSignificantBit((beforeLastShift & mask) ^ result);
        break;
      }
      default: {                                          // `SAR`.
        const signedOperand = operand & (1 << topBit) ? operand - (1 << bits) : operand;
        const beforeLastShift = signedOperand >> Math.min(count - 1, 31);
        result = (beforeLastShift >> 1) & mask;
        carryOut = beforeLastShift & 1;
        overflow = mostSignificantBit((beforeLastShift & mask) ^ result);
      }
    }
    this.setArithmeticFlags((carryOut ? CARRY_FLAG : 0) | (overflow ? OVERFLOW_FLAG : 0) | this.signZeroParity(result, bits));
    return result;
  }

  /** Sets the flags after `MUL` or `IMUL`. */
  private setMultiplyFlags(low: number, carry: boolean, bits: number) {
    this.setArithmeticFlags(this.signZeroParity(low, bits) | (carry ? CARRY_FLAG | OVERFLOW_FLAG : 0));
  }

  /** Gives the result of condition code `conditionCode` (the conditional jumps [`Jcc`]). */
  private conditionHolds(conditionCode: number): boolean {
    const flags = this.flags;
    let holds: boolean;
    switch (conditionCode >> 1) {
      case 0: holds = !!(flags & OVERFLOW_FLAG); break;
      case 1: holds = !!(flags & CARRY_FLAG); break;
      case 2: holds = !!(flags & ZERO_FLAG); break;
      case 3: holds = !!(flags & (CARRY_FLAG | ZERO_FLAG)); break;
      case 4: holds = !!(flags & SIGN_FLAG); break;
      case 5: holds = !!(flags & PARITY_FLAG); break;
      case 6: holds = !(flags & SIGN_FLAG) !== !(flags & OVERFLOW_FLAG); break;
      default: holds = (!(flags & SIGN_FLAG) !== !(flags & OVERFLOW_FLAG)) || !!(flags & ZERO_FLAG);
    }
    return conditionCode & 1 ? !holds : holds;
  }

  /** Raises processor exception exceptionNumber with the instruction pointer at the instruction. */
  private fault(exceptionNumber: number) {
    this.instructionPointer = this.startInstructionPointer;
    this.onInterrupt(exceptionNumber);
  }

  // ---- String instructions ----------------------------------------------------------------------
  /**
   * Does one iteration (or the whole instruction without a repeat prefix). With the repeat prefix [`REP`], it sets
   * the instruction pointer back to the instruction.
   */
  private string(opcode: number) {
    const isWord = (opcode & 1) === 1, size = isWord ? 2 : 1;
    const registers = this.registers;
    if (this.repeatPrefix && registers[COUNTER] === 0) return;
    const step = this.flags & DIRECTION_FLAG ? -size : size;
    const sourceAddress = () => this.dataSegmentBase() * 16 + registers[SOURCE_INDEX];
    const destinationAddress = () => this.segments[EXTRA_SEGMENT] * 16 + registers[DESTINATION_INDEX];
    let compares = false;
    switch (opcode & 0xFE) {
      case 0xA4: {
        const value = isWord ? this.readWord(sourceAddress()) : this.readByte(sourceAddress());
        if (isWord) this.writeWord(destinationAddress(), value); else this.writeByte(destinationAddress(), value);
        registers[SOURCE_INDEX] += step; registers[DESTINATION_INDEX] += step; break;
      }
      case 0xA6: {
        const left = isWord ? this.readWord(sourceAddress()) : this.readByte(sourceAddress());
        const right = isWord ? this.readWord(destinationAddress()) : this.readByte(destinationAddress());
        this.subtract(left, right, 0, isWord ? 16 : 8);
        registers[SOURCE_INDEX] += step; registers[DESTINATION_INDEX] += step; compares = true; break;
      }
      case 0xAA:
        if (isWord) this.writeWord(destinationAddress(), registers[ACCUMULATOR]);
        else this.writeByte(destinationAddress(), registers[ACCUMULATOR] & 0xFF);
        registers[DESTINATION_INDEX] += step; break;
      case 0xAC:
        if (isWord) registers[ACCUMULATOR] = this.readWord(sourceAddress()); else this.set8(0, this.readByte(sourceAddress()));
        registers[SOURCE_INDEX] += step; break;
      case 0xAE: {
        const right = isWord ? this.readWord(destinationAddress()) : this.readByte(destinationAddress());
        this.subtract(isWord ? registers[ACCUMULATOR] : registers[ACCUMULATOR] & 0xFF, right, 0, isWord ? 16 : 8);
        registers[DESTINATION_INDEX] += step; compares = true; break;
      }
      case 0x6C: {
        const value = this.portIn(registers[DATA_REGISTER], isWord ? 2 : 1);
        if (isWord) this.writeWord(destinationAddress(), value); else this.writeByte(destinationAddress(), value);
        registers[DESTINATION_INDEX] += step; break;
      }
      case 0x6E: {
        const value = isWord ? this.readWord(sourceAddress()) : this.readByte(sourceAddress());
        this.portOut(registers[DATA_REGISTER], isWord ? 2 : 1, value);
        registers[SOURCE_INDEX] += step; break;
      }
    }
    if (!this.repeatPrefix) return;
    registers[COUNTER]--;
    if (compares && ((this.repeatPrefix === 0xF3) !== !!(this.flags & ZERO_FLAG))) return;
    // `QEMU` runs each iteration as a new instruction and tests the counter [`CX`] = 0 only on entry. Thus one more
    // (empty) execution follows the last iteration, as the code hook of Unicorn shows.
    this.instructionPointer = this.startInstructionPointer;
  }

  // ---- Execution ------------------------------------------------------------------------------------
  /** Runs up to `count` instructions. It stops early when a callback sets stopRequested. */
  run(count: number): number {
    this.stopRequested = false;
    const start = this.instructionCount;
    const end = start + count;
    while (this.instructionCount < end) {
      if (this.onStep) this.onStep(this);
      this.instructionCount++;
      this.step();
      if (this.stopRequested) break;
    }
    return this.instructionCount - start;
  }

  /** Runs one instruction. */
  step() {
    const registers = this.registers, segments = this.segments;
    this.startInstructionPointer = this.instructionPointer;
    this.segmentOverride = -1;
    this.repeatPrefix = 0;
    let opcode: number;
    for (;;) {
      opcode = this.fetchByte();
      if (opcode === 0x26 || opcode === 0x2E || opcode === 0x36 || opcode === 0x3E) this.segmentOverride = (opcode >> 3) & 3;
      else if (opcode === 0xF2 || opcode === 0xF3) this.repeatPrefix = opcode;
      else if (opcode !== 0xF0) break;
    }

    if (opcode < 0x40 && (opcode & 7) < 6) {            // The arithmetic logic group.
      const operation = opcode >> 3, isWord = (opcode & 1) === 1, bits = isWord ? 16 : 8;
      switch (opcode & 7) {
        case 0: case 1: {
          this.decodeAddressing();
          const result = this.arithmeticLogic(operation, this.readOperand(isWord), this.readRegisterOperand(isWord), bits);
          if (operation !== 7) this.writeOperand(isWord, result);
          return;
        }
        case 2: case 3: {
          this.decodeAddressing();
          const result = this.arithmeticLogic(operation, this.readRegisterOperand(isWord), this.readOperand(isWord), bits);
          if (operation !== 7) this.writeRegisterOperand(isWord, result);
          return;
        }
        case 4: {
          const result = this.arithmeticLogic(operation, registers[ACCUMULATOR] & 0xFF, this.fetchByte(), 8);
          if (operation !== 7) this.set8(0, result);
          return;
        }
        case 5: {
          const result = this.arithmeticLogic(operation, registers[ACCUMULATOR], this.fetchWord(), 16);
          if (operation !== 7) registers[ACCUMULATOR] = result;
          return;
        }
      }
    }

    switch (opcode) {
      case 0x06: case 0x0E: case 0x16: case 0x1E: this.push(segments[opcode >> 3]); return;
      case 0x07: case 0x17: case 0x1F: segments[opcode >> 3] = this.pop(); return;
      case 0x27: case 0x2F: this.decimalAdjust(opcode === 0x2F); return;
      case 0x37: case 0x3F: this.asciiAdjust(opcode === 0x3F); return;
    }
    if (opcode >= 0x40 && opcode < 0x50) {
      const registerIndex = opcode & 7;
      registers[registerIndex] = this.incrementOrDecrement(registers[registerIndex], 16, opcode < 0x48 ? 1 : -1);
      return;
    }
    if (opcode >= 0x50 && opcode < 0x58) {
      this.push(opcode === 0x54 ? registers[STACK_POINTER] : registers[opcode & 7]);
      return;
    }
    if (opcode >= 0x58 && opcode < 0x60) { const value = this.pop(); registers[opcode & 7] = value; return; }
    if (opcode >= 0x70 && opcode < 0x80) {
      const displacement = this.fetchSignedByte();
      if (this.conditionHolds(opcode & 15)) this.instructionPointer = (this.instructionPointer + displacement) & 0xFFFF;
      return;
    }
    if (opcode >= 0x91 && opcode < 0x98) {
      const registerIndex = opcode & 7, accumulatorBefore = registers[ACCUMULATOR];
      registers[ACCUMULATOR] = registers[registerIndex]; registers[registerIndex] = accumulatorBefore;
      return;
    }
    if (opcode >= 0xB0 && opcode < 0xB8) { this.set8(opcode & 7, this.fetchByte()); return; }
    if (opcode >= 0xB8 && opcode < 0xC0) { registers[opcode & 7] = this.fetchWord(); return; }
    if (opcode >= 0xD8 && opcode < 0xE0) throw new CpuFault(`x87 instruction ${opcode.toString(16)} at ${this.where()}`);

    switch (opcode) {
      case 0x60: {
        const stackPointerBefore = registers[STACK_POINTER];
        for (const registerIndex of [ACCUMULATOR, COUNTER, DATA_REGISTER, BASE_REGISTER]) this.push(registers[registerIndex]);
        this.push(stackPointerBefore);
        for (const registerIndex of [BASE_POINTER, SOURCE_INDEX, DESTINATION_INDEX]) this.push(registers[registerIndex]);
        return;
      }
      case 0x61: {
        for (const registerIndex of [DESTINATION_INDEX, SOURCE_INDEX, BASE_POINTER]) registers[registerIndex] = this.pop();
        this.pop();
        for (const registerIndex of [BASE_REGISTER, DATA_REGISTER, COUNTER, ACCUMULATOR]) registers[registerIndex] = this.pop();
        return;
      }
      case 0x62: {
        this.decodeAddressing();
        const address = this.effectiveAddress();
        const value = this.registers[this.registerField] << 16 >> 16;
        const lowerBound = this.readWord(address) << 16 >> 16, upperBound = this.readWord(address + 2) << 16 >> 16;
        if (value < lowerBound || value > upperBound) this.fault(5);
        return;
      }
      case 0x68: this.push(this.fetchWord()); return;
      case 0x6A: this.push(this.fetchSignedByte() & 0xFFFF); return;
      case 0x69: case 0x6B: {
        this.decodeAddressing();
        const left = this.readOperandWord() << 16 >> 16;
        const right = opcode === 0x69 ? this.fetchWord() << 16 >> 16 : this.fetchSignedByte();
        const product = left * right, low = product & 0xFFFF;
        this.writeRegisterOperand(true, low);
        this.setMultiplyFlags(low, product !== (low << 16 >> 16), 16);
        return;
      }
      case 0x6C: case 0x6D: case 0x6E: case 0x6F: this.string(opcode); return;
      case 0x80: case 0x81: case 0x82: case 0x83: {
        const isWord = (opcode & 1) === 1;
        this.decodeAddressing();
        const left = this.readOperand(isWord);
        const right = opcode === 0x81 ? this.fetchWord() : opcode === 0x83 ? this.fetchSignedByte() & 0xFFFF : this.fetchByte();
        const result = this.arithmeticLogic(this.registerField, left, right, isWord ? 16 : 8);
        if (this.registerField !== 7) this.writeOperand(isWord, result);
        return;
      }
      case 0x84: case 0x85: {
        const isWord = opcode === 0x85;
        this.decodeAddressing();
        this.logic(this.readOperand(isWord) & this.readRegisterOperand(isWord), isWord ? 16 : 8);
        return;
      }
      case 0x86: case 0x87: {
        const isWord = opcode === 0x87;
        this.decodeAddressing();
        const operandValue = this.readOperand(isWord), registerValue = this.readRegisterOperand(isWord);
        this.writeOperand(isWord, registerValue); this.writeRegisterOperand(isWord, operandValue);
        return;
      }
      case 0x88: case 0x89: {
        const isWord = opcode === 0x89;
        this.decodeAddressing(); this.writeOperand(isWord, this.readRegisterOperand(isWord));
        return;
      }
      case 0x8A: case 0x8B: {
        const isWord = opcode === 0x8B;
        this.decodeAddressing(); this.writeRegisterOperand(isWord, this.readOperand(isWord));
        return;
      }
      case 0x8C: this.decodeAddressing(); this.writeOperandWord(segments[this.registerField & 3]); return;
      case 0x8D: this.decodeAddressing(); registers[this.registerField] = this.effectiveOffset; return;
      case 0x8E: this.decodeAddressing(); segments[this.registerField & 3] = this.readOperandWord(); return;
      case 0x8F: { const value = this.pop(); this.decodeAddressing(); this.writeOperandWord(value); return; }
      case 0x90: return;
      case 0x98:
        registers[ACCUMULATOR] = (registers[ACCUMULATOR] & 0x80) ? registers[ACCUMULATOR] | 0xFF00 : registers[ACCUMULATOR] & 0xFF;
        return;
      case 0x99: registers[DATA_REGISTER] = registers[ACCUMULATOR] & 0x8000 ? 0xFFFF : 0; return;
      case 0x9A: {
        const targetOffset = this.fetchWord(), targetSegment = this.fetchWord();
        this.push(segments[CODE_SEGMENT]); this.push(this.instructionPointer);
        segments[CODE_SEGMENT] = targetSegment; this.instructionPointer = targetOffset;
        return;
      }
      case 0x9B: return;
      case 0x9C: this.push(this.flags); return;
      case 0x9D: this.writeFlags(this.pop()); return;
      case 0x9E:
        this.flags = (this.flags & 0xFF00) |
          ((registers[ACCUMULATOR] >> 8) & (SIGN_FLAG | ZERO_FLAG | AUXILIARY_CARRY_FLAG | PARITY_FLAG | CARRY_FLAG)) | 2;
        return;
      case 0x9F: this.set8(4, (this.flags & 0xD5) | 2); return;
      case 0xA0: this.set8(0, this.readByte(this.dataSegmentBase() * 16 + this.fetchWord())); return;
      case 0xA1: registers[ACCUMULATOR] = this.readWord(this.dataSegmentBase() * 16 + this.fetchWord()); return;
      case 0xA2: this.writeByte(this.dataSegmentBase() * 16 + this.fetchWord(), registers[ACCUMULATOR]); return;
      case 0xA3: this.writeWord(this.dataSegmentBase() * 16 + this.fetchWord(), registers[ACCUMULATOR]); return;
      case 0xA4: case 0xA5: case 0xA6: case 0xA7: case 0xAA: case 0xAB: case 0xAC: case 0xAD: case 0xAE: case 0xAF:
        this.string(opcode); return;
      case 0xA8: this.logic((registers[ACCUMULATOR] & 0xFF) & this.fetchByte(), 8); return;
      case 0xA9: this.logic(registers[ACCUMULATOR] & this.fetchWord(), 16); return;
      case 0xC0: case 0xC1: case 0xD0: case 0xD1: case 0xD2: case 0xD3: {
        const isWord = (opcode & 1) === 1;
        this.decodeAddressing();
        const operand = this.readOperand(isWord);
        const shiftCount = opcode <= 0xC1 ? this.fetchByte() : opcode <= 0xD1 ? 1 : registers[COUNTER] & 0xFF;
        this.writeOperand(isWord, this.shift(this.registerField, operand, shiftCount, isWord ? 16 : 8));
        return;
      }
      case 0xC2: {
        const bytesToRelease = this.fetchWord();
        this.instructionPointer = this.pop(); registers[STACK_POINTER] += bytesToRelease;
        return;
      }
      case 0xC3: this.instructionPointer = this.pop(); return;
      case 0xC4: case 0xC5: {
        this.decodeAddressing();
        const address = this.effectiveAddress();
        registers[this.registerField] = this.readWord(address);
        segments[opcode === 0xC4 ? EXTRA_SEGMENT : DATA_SEGMENT] = this.readWord(address + 2);
        return;
      }
      case 0xC6: this.decodeAddressing(); this.writeOperandByte(this.fetchByte()); return;
      case 0xC7: this.decodeAddressing(); this.writeOperandWord(this.fetchWord()); return;
      case 0xC8: {
        const size = this.fetchWord(), level = this.fetchByte() & 31;
        this.push(registers[BASE_POINTER]);
        const frame = registers[STACK_POINTER];
        for (let nesting = 1; nesting < level; nesting++) {
          registers[BASE_POINTER] -= 2;
          this.push(this.readWord(segments[STACK_SEGMENT] * 16 + registers[BASE_POINTER]));
        }
        if (level > 0) this.push(frame);
        registers[BASE_POINTER] = frame;
        registers[STACK_POINTER] -= size;
        return;
      }
      case 0xC9: registers[STACK_POINTER] = registers[BASE_POINTER]; registers[BASE_POINTER] = this.pop(); return;
      case 0xCA: {
        const bytesToRelease = this.fetchWord();
        this.instructionPointer = this.pop(); segments[CODE_SEGMENT] = this.pop(); registers[STACK_POINTER] += bytesToRelease;
        return;
      }
      case 0xCB: this.instructionPointer = this.pop(); segments[CODE_SEGMENT] = this.pop(); return;
      case 0xCC: this.onInterrupt(3); return;
      case 0xCD: this.onInterrupt(this.fetchByte()); return;
      case 0xCE: if (this.flags & OVERFLOW_FLAG) this.onInterrupt(4); return;
      case 0xCF:
        this.instructionPointer = this.pop(); segments[CODE_SEGMENT] = this.pop(); this.writeFlags(this.pop());
        return;
      case 0xD4: {
        const base = this.fetchByte();
        if (base === 0) { this.fault(0); return; }
        const accumulatorLow = registers[ACCUMULATOR] & 0xFF;
        registers[ACCUMULATOR] = ((Math.floor(accumulatorLow / base)) << 8) | (accumulatorLow % base);
        this.logic(registers[ACCUMULATOR] & 0xFF, 8);
        return;
      }
      case 0xD5: {
        const base = this.fetchByte();
        const accumulatorLow = ((registers[ACCUMULATOR] >> 8) * base + (registers[ACCUMULATOR] & 0xFF)) & 0xFF;
        registers[ACCUMULATOR] = accumulatorLow; this.logic(accumulatorLow, 8);
        return;
      }
      case 0xD6: this.set8(0, this.flags & CARRY_FLAG ? 0xFF : 0); return;
      case 0xD7:
        this.set8(0, this.readByte(this.dataSegmentBase() * 16 + ((registers[BASE_REGISTER] + (registers[ACCUMULATOR] & 0xFF)) & 0xFFFF)));
        return;
      case 0xE0: case 0xE1: case 0xE2: {
        const displacement = this.fetchSignedByte();
        registers[COUNTER]--;
        const zeroFlagSet = !!(this.flags & ZERO_FLAG);
        if (registers[COUNTER] !== 0 && (opcode === 0xE2 || (opcode === 0xE1 ? zeroFlagSet : !zeroFlagSet))) {
          this.instructionPointer = (this.instructionPointer + displacement) & 0xFFFF;
        }
        return;
      }
      case 0xE3: {
        const displacement = this.fetchSignedByte();
        if (registers[COUNTER] === 0) this.instructionPointer = (this.instructionPointer + displacement) & 0xFFFF;
        return;
      }
      case 0xE4: this.set8(0, this.portIn(this.fetchByte(), 1)); return;
      case 0xE5: registers[ACCUMULATOR] = this.portIn(this.fetchByte(), 2); return;
      case 0xE6: this.portOut(this.fetchByte(), 1, registers[ACCUMULATOR] & 0xFF); return;
      case 0xE7: this.portOut(this.fetchByte(), 2, registers[ACCUMULATOR]); return;
      case 0xE8: {
        const displacement = this.fetchWord();
        this.push(this.instructionPointer); this.instructionPointer = (this.instructionPointer + displacement) & 0xFFFF;
        return;
      }
      case 0xE9: { const displacement = this.fetchWord(); this.instructionPointer = (this.instructionPointer + displacement) & 0xFFFF; return; }
      case 0xEA: {
        const targetOffset = this.fetchWord(), targetSegment = this.fetchWord();
        segments[CODE_SEGMENT] = targetSegment; this.instructionPointer = targetOffset;
        return;
      }
      case 0xEB: { const displacement = this.fetchSignedByte(); this.instructionPointer = (this.instructionPointer + displacement) & 0xFFFF; return; }
      case 0xEC: this.set8(0, this.portIn(registers[DATA_REGISTER], 1)); return;
      case 0xED: registers[ACCUMULATOR] = this.portIn(registers[DATA_REGISTER], 2); return;
      case 0xEE: this.portOut(registers[DATA_REGISTER], 1, registers[ACCUMULATOR] & 0xFF); return;
      case 0xEF: this.portOut(registers[DATA_REGISTER], 2, registers[ACCUMULATOR]); return;
      case 0xF4: this.stopRequested = true; return;
      case 0xF5: this.flags ^= CARRY_FLAG; return;
      case 0xF6: case 0xF7: this.group3(opcode === 0xF7); return;
      case 0xF8: this.flags &= ~CARRY_FLAG; return;
      case 0xF9: this.flags |= CARRY_FLAG; return;
      case 0xFA: this.flags &= ~INTERRUPT_FLAG; return;
      case 0xFB: this.flags |= INTERRUPT_FLAG; return;
      case 0xFC: this.flags &= ~DIRECTION_FLAG; return;
      case 0xFD: this.flags |= DIRECTION_FLAG; return;
      case 0xFE: {
        this.decodeAddressing();
        if (this.registerField > 1) throw new CpuFault(`bad FE /${this.registerField} at ${this.where()}`);
        this.writeOperandByte(this.incrementOrDecrement(this.readOperandByte(), 8, this.registerField === 0 ? 1 : -1));
        return;
      }
      case 0xFF: this.group5(); return;
    }
    throw new CpuFault(`unimplemented opcode ${opcode.toString(16).padStart(2, '0')} at ${this.where()}`);
  }

  /** Does group 3 (`TEST, NOT, NEG, MUL, IMUL, DIV, IDIV`). */
  private group3(isWord: boolean) {
    const registers = this.registers;
    this.decodeAddressing();
    const bits = isWord ? 16 : 8;
    switch (this.registerField) {
      case 0: case 1: {
        const operand = this.readOperand(isWord);
        this.logic(operand & (isWord ? this.fetchWord() : this.fetchByte()), bits);
        return;
      }
      case 2: this.writeOperand(isWord, ~this.readOperand(isWord) & (isWord ? 0xFFFF : 0xFF)); return;
      case 3: this.writeOperand(isWord, this.subtract(0, this.readOperand(isWord), 0, bits)); return;
      case 4: {
        const operand = this.readOperand(isWord);
        if (isWord) {
          const product = registers[ACCUMULATOR] * operand;
          registers[ACCUMULATOR] = product & 0xFFFF; registers[DATA_REGISTER] = Math.floor(product / 0x10000);
          this.setMultiplyFlags(registers[ACCUMULATOR], registers[DATA_REGISTER] !== 0, 16);
        } else {
          const product = (registers[ACCUMULATOR] & 0xFF) * operand;
          registers[ACCUMULATOR] = product;
          this.setMultiplyFlags(product & 0xFF, (product & 0xFF00) !== 0, 8);
        }
        return;
      }
      case 5: {
        const operand = this.readOperand(isWord);
        if (isWord) {
          const product = (registers[ACCUMULATOR] << 16 >> 16) * (operand << 16 >> 16);
          const low = product & 0xFFFF;
          registers[ACCUMULATOR] = low; registers[DATA_REGISTER] = (product >> 16) & 0xFFFF;
          this.setMultiplyFlags(low, product !== (low << 16 >> 16), 16);
        } else {
          const product = ((registers[ACCUMULATOR] & 0xFF) << 24 >> 24) * (operand << 24 >> 24);
          registers[ACCUMULATOR] = product & 0xFFFF;
          this.setMultiplyFlags(product & 0xFF, product !== ((product & 0xFF) << 24 >> 24), 8);
        }
        return;
      }
      case 6: {
        const divisor = this.readOperand(isWord);
        if (divisor === 0) { this.fault(0); return; }
        if (isWord) {
          const dividend = registers[DATA_REGISTER] * 0x10000 + registers[ACCUMULATOR];
          const quotient = Math.floor(dividend / divisor);
          if (quotient > 0xFFFF) { this.fault(0); return; }
          registers[DATA_REGISTER] = dividend % divisor; registers[ACCUMULATOR] = quotient;
        } else {
          const dividend = registers[ACCUMULATOR], quotient = Math.floor(dividend / divisor);
          if (quotient > 0xFF) { this.fault(0); return; }
          registers[ACCUMULATOR] = ((dividend % divisor) << 8) | quotient;
        }
        return;
      }
      default: {
        const operand = this.readOperand(isWord);
        if (operand === 0) { this.fault(0); return; }
        if (isWord) {
          const dividend = ((registers[DATA_REGISTER] << 16) | registers[ACCUMULATOR]) | 0, divisor = operand << 16 >> 16;
          const quotient = Math.trunc(dividend / divisor);
          if (quotient > 32767 || quotient < -32768) { this.fault(0); return; }
          registers[ACCUMULATOR] = quotient & 0xFFFF; registers[DATA_REGISTER] = (dividend - quotient * divisor) & 0xFFFF;
        } else {
          const dividend = registers[ACCUMULATOR] << 16 >> 16, divisor = operand << 24 >> 24;
          const quotient = Math.trunc(dividend / divisor);
          if (quotient > 127 || quotient < -128) { this.fault(0); return; }
          registers[ACCUMULATOR] = (((dividend - quotient * divisor) & 0xFF) << 8) | (quotient & 0xFF);
        }
      }
    }
  }

  /** Does group 5 (`INC, DEC, CALL, JMP, PUSH` on a 16-bit register-or-memory operand). */
  private group5() {
    const registers = this.registers, segments = this.segments;
    this.decodeAddressing();
    switch (this.registerField) {
      case 0: this.writeOperandWord(this.incrementOrDecrement(this.readOperandWord(), 16, 1)); return;
      case 1: this.writeOperandWord(this.incrementOrDecrement(this.readOperandWord(), 16, -1)); return;
      case 2: { const target = this.readOperandWord(); this.push(this.instructionPointer); this.instructionPointer = target; return; }
      case 3: {
        const address = this.effectiveAddress();
        const targetOffset = this.readWord(address), targetSegment = this.readWord(address + 2);
        this.push(segments[CODE_SEGMENT]); this.push(this.instructionPointer);
        segments[CODE_SEGMENT] = targetSegment; this.instructionPointer = targetOffset;
        return;
      }
      case 4: this.instructionPointer = this.readOperandWord(); return;
      case 5: {
        const address = this.effectiveAddress();
        this.instructionPointer = this.readWord(address); segments[CODE_SEGMENT] = this.readWord(address + 2);
        return;
      }
      case 6: {
        const value = this.readOperandWord();
        this.push(this.addressingMode === 3 && this.operandField === STACK_POINTER ? registers[STACK_POINTER] : value);
        return;
      }
    }
    throw new CpuFault(`bad FF /7 at ${this.where()}`);
  }

  /** Does the decimal adjust after an addition or a subtraction (`DAA` or `DAS`). */
  private decimalAdjust(subtract: boolean) {
    let accumulatorLow = this.registers[ACCUMULATOR] & 0xFF;
    const originalLow = accumulatorLow, originalCarry = this.flags & CARRY_FLAG;
    let carry = 0, auxiliaryCarry = 0;
    if ((accumulatorLow & 0x0F) > 9 || this.flags & AUXILIARY_CARRY_FLAG) {
      accumulatorLow = subtract ? accumulatorLow - 6 : accumulatorLow + 6;
      auxiliaryCarry = AUXILIARY_CARRY_FLAG;
      carry = originalCarry | (subtract ? (originalLow < 6 ? 1 : 0) : (accumulatorLow > 0xFF ? 1 : 0));
      accumulatorLow &= 0xFF;
    }
    if (originalLow > 0x99 || originalCarry) {
      accumulatorLow = (subtract ? accumulatorLow - 0x60 : accumulatorLow + 0x60) & 0xFF;
      carry = CARRY_FLAG;
    }
    this.set8(0, accumulatorLow);
    this.flags = (this.flags & ~(CARRY_FLAG | PARITY_FLAG | AUXILIARY_CARRY_FLAG | ZERO_FLAG | SIGN_FLAG)) |
      (carry ? CARRY_FLAG : 0) | auxiliaryCarry | this.signZeroParity(accumulatorLow, 8);
  }

  /** Does the ASCII (American Standard Code for Information Interchange) adjust after an addition or a subtraction (`AAA` or `AAS`). */
  private asciiAdjust(subtract: boolean) {
    const registers = this.registers;
    if ((registers[ACCUMULATOR] & 0x0F) > 9 || this.flags & AUXILIARY_CARRY_FLAG) {
      if (subtract) {
        registers[ACCUMULATOR] = (registers[ACCUMULATOR] - 6) & 0xFFFF;
        registers[ACCUMULATOR] = (registers[ACCUMULATOR] & 0x00FF) | ((((registers[ACCUMULATOR] >> 8) - 1) & 0xFF) << 8);
      } else { registers[ACCUMULATOR] = (registers[ACCUMULATOR] + 0x106) & 0xFFFF; }
      this.flags |= AUXILIARY_CARRY_FLAG | CARRY_FLAG;
    } else this.flags &= ~(AUXILIARY_CARRY_FLAG | CARRY_FLAG);
    this.set8(0, registers[ACCUMULATOR] & 0x0F);
  }

  /** Gives the code segment and instruction pointer [`CS:IP`] of the instruction, for error texts. */
  where(): string {
    const hexadecimalWord = (value: number) => value.toString(16).padStart(4, '0');
    return `${hexadecimalWord(this.segments[CODE_SEGMENT])}:${hexadecimalWord(this.startInstructionPointer)}`;
  }
}
