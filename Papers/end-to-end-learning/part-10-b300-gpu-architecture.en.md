---
title: Chapter 10 - B300 GPU Architecture and Performance
type: technical-survey
sources:
  - https://developer.nvidia.com/blog/inside-nvidia-blackwell-ultra-the-chip-powering-the-ai-factory-era/
  - https://docs.nvidia.com/cuda/parallel-thread-execution/index.html
  - https://docs.nvidia.com/cutlass/latest/media/docs/cpp/blackwell_functionality.html
related:
  - "[[end-to-end-learning]]"
created: 2026-10-12
updated: 2026-10-13
---

# Chapter 10: B300 GPU Architecture and Performance

## From HBM to Tensor Cores: Understanding the GPU Through One FP8 Matrix Tile

[中文版](<./part-10-B300 GPU架构与性能分析.md>) · Prerequisite: [Chapter 7: Programs and Computing Systems](./part-7-程序实现与计算系统.md)

## Abstract

Large-model computation places three connected demands on a GPU: perform large amounts of matrix multiply-accumulate work on weights and activations, reuse that data close to execution units, and continuously prepare subsequent inputs while computation proceeds. B300's Blackwell Ultra architecture addresses these demands through dual-die compute organization, fifth-generation Tensor Cores, dedicated Tensor Memory, and asynchronous data movement.

This chapter introduces the complete GPU, its SMs, matrix execution, and memory system, then follows one dense FP8 matrix multiplication from HBM through shared memory, Tensor Cores, TMEM, and output. It derives compute ceilings from instruction work, execution-resource counts, and clock frequency, and budgets the bandwidth, reuse, and pipeline depth required to approach them.

## 1. Blackwell Ultra architecture

Blackwell Ultra retains the basic organization of NVIDIA datacenter GPUs: multiple SMs execute thread blocks in parallel, sharing a GPU-level cache and external memory. It extends computation across two connected dies and equips matrix execution with dedicated accumulator storage and asynchronous execution paths. Large matrices are partitioned into local work tiles; inside an SM, inputs are reused in local buffers, partial sums remain on chip, and completed results return to device memory. [R1](#r1)

### 1.1 The complete GPU: two dies, compute clusters, and HBM

![Official NVIDIA Blackwell Ultra architecture: HBM controllers, L2, GPCs, NV-HBI, and external interfaces](https://developer-blogs.nvidia.com/wp-content/uploads/2025/08/NVIDIA-Blackwell-Ultra-GPU-chip-png.webp)

*Figure 1. Full Blackwell Ultra chip organization. The replicated compute regions, L2, and HBM controllers together constitute one CUDA device. Source: NVIDIA, [Blackwell Ultra architecture article, Figure 1](https://developer.nvidia.com/blog/inside-nvidia-blackwell-ultra-the-chip-powering-the-ai-factory-era/). Image copyright NVIDIA.*

#### Two compute dies form one CUDA device

A **compute die** is silicon integrating execution units, on-chip storage, and control circuitry. Manufactured on TSMC 4NP, Blackwell Ultra combines two near-reticle-sized compute dies with approximately 208 billion transistors in total. This expands the available compute and storage resources while preserving a single CUDA device's programming model. [R1](#r1)

The dies communicate through **NV-HBI (NVIDIA High-Bandwidth Interface)** at 10 TB/s. Compute clusters, L2, and memory interfaces are distributed across the two dies in Figure 1, with NV-HBI integrating cross-die accesses into the unified compute and memory system. Software submits work to one GPU; hardware services requests through the relevant caches, memory interfaces, and cross-die paths.

A **package** integrates compute dies, HBM stacks, and their electrical connections into a device; the surrounding module supplies power, cooling, and system connectivity. The software-visible **logical GPU** is the object of device enumeration, work submission, and device-resource management. Blackwell Ultra's two compute dies belong to one logical GPU and communicate through NV-HBI, while communication with other GPUs uses the NVLink system introduced later.

#### The GPC, TPC, and SM compute hierarchy

A **GPC (Graphics Processing Cluster)** organizes a relatively large group of GPU compute resources. **TPCs (Texture Processing Clusters)** form intermediate groups containing **SMs (Streaming Multiprocessors)** and related functionality. Each SM retains its own thread state, instruction scheduling, and local storage, independently advancing its assigned thread blocks. GPC/TPC names originate in NVIDIA's graphics architecture and also describe the compute hierarchy of datacenter GPUs. [R1](#r1), [R6](#r6)

This hierarchy also defines cooperation scopes. A thread block uses local resources on its SM. For cooperation across blocks, a thread-block cluster places multiple blocks together within one GPC, enabling synchronization and access to one another's shared memory. Section 1.5 develops this hardware-supported local sharing mechanism. [R14](#r14)

An SM contains two important types of arithmetic units. A **CUDA Core** is a hardware lane for ordinary thread-level arithmetic; a **Tensor Core** is dedicated hardware for matrix multiply-accumulate. They are peer execution resources within the SM, operating at different granularities. **Fifth-generation** identifies the Tensor Core architecture generation. Sections 1.2 and 1.3 develop ordinary and matrix execution, respectively.

On the storage side, **HBM3e (High Bandwidth Memory)** is in-package stacked DRAM providing capacity for complete matrices. An **HBM controller** translates on-chip read/write requests into DRAM operations. **L2 cache** is an on-chip cache shared by SMs, retaining data copies to reduce repeated HBM accesses. The **on-chip interconnect** carries requests and data between SMs, L2, and memory controllers; NV-HBI provides the internal connection across compute dies.

#### Full-architecture resource scale

This inventory uses NVIDIA's **full Blackwell Ultra implementation**; Appendix A distinguishes enabled resources and performance specifications for actual B300 products. [R1](#r1)

| Component | Whole-GPU scale | Architectural role |
|---|---|---|
| Compute die | 2 | Integrate compute, on-chip storage, and interface logic |
| GPC | 8 | Organize compute resources into larger clusters |
| SM | 160 | Maintain resident threads, schedule instructions, and organize local computation |
| CUDA Core | 128 per SM, **20,480 total** | Ordinary floating-point and integer thread arithmetic |
| Fifth-generation Tensor Core | 4 per SM, **640 total** | Matrix multiply-accumulate |
| L2 cache | GPU-wide, physically distributed on-chip cache | Reuse data across SMs |
| HBM controllers | Sixteen 512-bit interfaces, 8,192 bits total | Schedule DRAM accesses and return data |
| HBM3e | Up to 288 GB, 8 TB/s | Store large matrices and supply the GPU |
| NV-HBI | 10 TB/s die-to-die interface | Join the compute dies into one cooperating GPU |

This replication matches the spatial parallelism of matrix multiplication: partition a large output matrix into submatrices, called **tiles**, and compute different tiles on different SMs. Each SM maintains its own execution state and local working set, while SMs obtain common inputs through L2 and HBM.

Moving from Figure 1 to the next section's SM diagram progressively magnifies the same hardware. This hierarchy index identifies the containment relationships:

```text
One logical GPU (implemented by two compute dies)     Figure 1: whole GPU
  +-- GPC: compute cluster
       +-- TPC: intermediate grouping of SMs and related functions
            +-- SM: thread scheduling and execution   Figure 2: one SM
                 +-- Schedulers, registers, CUDA cores, Tensor Cores, SFUs
                 +-- L1/shared memory, TMA, TMEM

Global-memory requests from multiple SMs reach the shared L2 and HBM system.
```

The table lists resource counts published for Blackwell Ultra. The hierarchy identifies GPC/TPC/SM containment, while subsequent calculations use the full 160-SM architecture model. Enabled configurations and performance specifications for HGX B300 products are distinguished in Appendix A.

The diagram also contains three system-level blocks. The **GigaThread Engine** distributes GPU work to GPCs/SMs. **MIG (Multi-Instance GPU) Control** manages isolated partitions of compute and associated memory resources. **NVDEC** is a dedicated video decoder supplying input to video processing. These blocks handle work distribution, resource isolation, and specialized processing, respectively. We next expand the SM that carries CUDA computation.

### 1.2 SM architecture: thread scheduling and general-purpose execution

![Official NVIDIA Blackwell Ultra SM diagram locating schedulers, registers, Tensor Cores, TMEM, TMA, and shared memory](https://developer-blogs.nvidia.com/wp-content/uploads/2025/08/Blackwell-Ultra-SM-architecture-png.webp)

*Figure 2. Blackwell Ultra SM. Four subpartitions each contain instruction scheduling, registers, and execution resources; SM-level TMA and L1/shared-memory resources appear below. Source: NVIDIA, [Blackwell Ultra architecture article, Figure 2](https://developer.nvidia.com/blog/inside-nvidia-blackwell-ultra-the-chip-powering-the-ai-factory-era/). Image copyright NVIDIA.*

A Blackwell Ultra SM contains four **SM subpartitions (SMSPs)**. Figure 2 places instruction fetch and scheduling at the top, subpartition register files and execution units in the middle, and SM-wide local storage and transfer resources below. Each subpartition has scheduling, register, and arithmetic resources; together they provide 128 CUDA Cores, four fifth-generation Tensor Cores, and 65,536 32-bit registers. [R1](#r1)

This organization keeps frequently used thread state near execution units. **Register files** retain addresses, loop variables, and ordinary arithmetic operands; execution pipelines read inputs and write results there. SM-wide L1/shared memory provides common local data storage for multiple execution paths, while dedicated TMEM retains matrix accumulation state. Thread execution and matrix execution consequently use distinct state stores whose interfaces are developed below.

#### Thread-block residency and warp scheduling

**CUDA** is NVIDIA's GPU programming platform. The CPU uses the runtime and driver to launch a **kernel**, a function executed by many GPU threads. One launch forms a **grid** partitioned into **thread blocks**, called **CTAs (Cooperative Thread Arrays)** in PTX. A CTA's threads execute on one SM, share that CTA's shared memory, and can synchronize within the block. [R14](#r14)

An SM admits a CTA by allocating registers, shared memory, and thread-execution resources. This is **residency**. Multiple CTAs can reside on an SM, with their number determined by block resource requirements and hardware capacity. Completed CTAs release resources for subsequent blocks. A kernel containing thousands of blocks can therefore execute in successive batches on hundreds of SMs.

Every 32 threads in a CTA form a **warp**. Each thread retains its own register values and execution state; its position within the warp is its **lane**. Ordinary arithmetic uses **SIMT (Single Instruction, Multiple Threads)**: one warp instruction applies the same operation to participating threads, each using its own data. Active thread sets control execution of divergent paths. [R14](#r14)

The **instruction cache** holds machine instructions, the **warp scheduler** selects dependency-ready instructions from resident warps, and **dispatch** sends them to accepting execution pipelines. While one warp waits for a load, another ready warp can issue instructions. Its register state is already on the SM, so the switch occurs directly in scheduling. **Occupancy**, the ratio of resident warps to the hardware maximum, measures available execution contexts; sustained execution also requires enough of their work to be ready. [R10](#r10), [R14](#r14)

#### CUDA Cores: ordinary thread-level arithmetic

A **CUDA Core** is a hardware execution lane for ordinary arithmetic. A thread's additions, multiplications, and **FMAs (Fused Multiply-Adds)** use these resources, usually with register inputs and outputs. An FMA fuses multiplication and addition with a single rounding of the combined result; integer paths participate in addressing, indexing, and loop calculations. Warp instructions submit active threads' operations to execution pipelines, with each thread operating on its own data.

In matrix multiplication (GEMM), ordinary arithmetic generates tile coordinates and addresses, handles boundaries, and performs output scaling and conversion. The 128 CUDA Core hardware lanes accept ready instructions, while SM registers and scheduling maintain a larger pool of thread contexts that continually supply work.

**SFUs (Special Function Units)** perform hardware operations used in functions such as exponentials. Softmax combines reduction, subtraction, exponentiation, and normalization, using both ordinary arithmetic and special-function paths. Blackwell Ultra specifically improves attention-related special-function throughput to better balance non-matrix processing with faster Tensor Cores. [R1](#r1)

**LD/ST (Load/Store)** executes thread read/write instructions. Loads issue requests from thread addresses and return data to registers; stores deliver register values to destination storage. This connects registers with L1/shared memory and lower memory levels, linking thread computation to data access.

#### A concrete example: ordinary multiply-add across 128 threads

Consider an ordinary FP32 affine transformation, with each thread computing one `y[i] = scale * x[i] + bias`. Input and output elements occupy four bytes each, and `scale` and `bias` are scalar parameters. The following CUDA-style pseudocode represents the kernel body; `fmaf` explicitly requests a fused multiply-add:

```text
i = blockIdx.x * blockDim.x + threadIdx.x;
if (i < n)
    y[i] = fmaf(scale, x[i], bias);
```

With `blockDim.x = 128`, one CTA contains four warps. For `blockIdx.x = 2` and `n >= 384`, its work is:

| Warp within CTA | `threadIdx.x` | Global element indices | Floating-point multiply-add work |
|---|---|---|---|
| 0 | 0–31 | 256–287 | 32 FMAs, 64 FLOPs |
| 1 | 32–63 | 288–319 | 32 FMAs, 64 FLOPs |
| 2 | 64–95 | 320–351 | 32 FMAs, 64 FLOPs |
| 3 | 96–127 | 352–383 | 32 FMAs, 64 FLOPs |

In warp 0, each of the 32 lanes has its own `i` and reads one `x[i]`. The **LD/ST path** organizes neighboring thread addresses into requests, returning cached or HBM data to registers. The **ordinary arithmetic path** performs an FMA for each active lane and retains its result in registers. A subsequent **store path** writes each result to the corresponding `y[i]`. One full-warp FMA expresses 32 scalar multiply-adds, or 64 FLOPs; addressing, bounds checks, and memory accesses use additional instructions.

This warp's array accesses require 128 useful input bytes and 128 useful output bytes. Consecutive lane addresses favor coalescing. This counts useful bytes for `x` and `y` separately from scalar-parameter supply; actual cache transactions and HBM traffic depend on alignment and cache hits. The complete CTA's arithmetic body is 128 FMAs, or 256 FLOPs, with execution time determined by issue capacity, arithmetic pipelines, and memory supply.

Bounds change the participating thread count. If `n = 300`, the same CTA processes only indices 256–299: warp 0 has 32 valid lanes, warp 1 has 12, and the other two warps have no valid outputs. Arithmetic work becomes 44 FMAs, or 88 FLOPs. **Block size, active thread count, and completed arithmetic work** can therefore be accounted for separately.

This also locates latency hiding. After a warp issues a load, its dependent FMA waits; a scheduler can select other ready warps that it manages. Returned data satisfies the original warp's dependency, making it eligible again. If all selectable warps wait for the same constrained resource, execution pipelines still have idle intervals. More resident threads provide more candidate work; layout, independent tasks, and memory supply determine when that work becomes ready. [R14](#r14), [R17](#r17)

### 1.3 Fifth-generation Tensor Cores: FP8 matrix execution and Tensor Memory

A **Tensor Core** performs **MMA (Matrix Multiply-Accumulate)**: multiply matrix tiles A and B and accumulate into result tile C. Tensor execution organizes the matrix's many multiplications and additions, reusing operands across output elements. Matrix instruction shape, data types, and layout define its work granularity.

Matrix operations have regular reuse: one A element multiplies several B elements to update an output row, and one B element contributes to several output rows. Tensor Cores organize multiplication, operand distribution, and accumulation around this structure, combining many scalar multiply-adds into matrix-level work. Ordinary CUDA FMAs use scalar operands in thread registers; tensor instructions specify a matrix tile's shape, layout, and result location.

General-purpose arithmetic can also implement matrix multiplication through FMA loops, with software arranging input loads and accumulation for output elements. The tensor path incorporates regular matrix layouts, operand reuse, and accumulation state into a dedicated interface. Ordinary instructions describe work through per-thread scalar operands, while matrix instructions describe an output tile and its input submatrices. Section 4.2 connects these granularities through a common operation count.

#### FP8 inputs and FP32 accumulation

Hopper introduced FP8 Tensor Cores and Transformer Engine. Blackwell Ultra's fifth-generation Tensor Cores retain FP8 support while organizing larger local work through new matrix-execution and storage interfaces. This chapter selects **E4M3 FP8**: each one-byte input contains one sign bit, four exponent bits, and three mantissa bits. Matrix partial sums use four-byte **FP32** elements. [R1](#r1), [R6](#r6)

Low-precision inputs reduce both matrix storage and operand traffic, while wider accumulation retains intermediate results through a long K reduction. **Transformer Engine** combines low-precision tensor hardware with software mechanisms for quantization, scale management, and conversion to control numerical range and precision. Our single GEMM uses already-quantized FP8 inputs and applies fixed scalar scales at output, defining one concrete computation for architectural analysis.

#### TMEM retains partial sums close to matrix execution

**Tensor Memory (TMEM)** is dedicated Blackwell on-chip storage with its own allocation and access instructions. Blackwell Ultra provides 256 KiB per SM for matrix accumulation state and other tensor data; ordinary thread registers continue serving addresses, control, and general-purpose computation. [R1](#r1), [R4](#r4)

This division matches tiled GEMM. An output tile receives successive K-input batches, each updating the same partial sums. Keeping them in TMEM lets subsequent MMA operations update existing results. Threads retrieve the completed reduction only when output processing begins. Larger output tiles consequently consume TMEM for their main accumulation state, while thread registers remain available for control and the current output fragment.

In our **shared/shared** path, both A and B reside in **shared memory**, program-managed scratchpad storage within an SM. Matrix instructions use **descriptors**, data structures holding operation parameters, to identify their addresses and layouts. FP32 accumulators reside in TMEM. The local path is:

```text
A and B in shared memory
          |
          v
    Tensor Core matrix pipeline <--> FP32 partial sums in TMEM
                                               |
                                               v
                                    Output processing in registers
```

Blackwell exposes these operations through the `tcgen05` family in the **PTX** virtual instruction set. After thread submission, the tensor engine executes asynchronously. Ordinary execution can advance work independent of the current matrix result, while consumers wait for the appropriate completion conditions before accessing results or reusing buffers. CUDA Cores, Tensor Cores, and their storage thereby form cooperating execution paths within an SM. Sections 4–7 develop instruction work, TMEM allocation, and completion ordering. [R4](#r4), [R8](#r8)

### 1.4 Memory system: registers, L1/shared memory, L2, and HBM

Matrix execution continually consumes inputs, requiring hierarchical data supply. Registers serve ordinary instructions, L1/shared memory handles local SM accesses, L2 retains reusable data across SMs, and HBM holds complete matrices. Shorter access distances trade against capacity, management requirements, and the cost of moving data into each level.

Programs access complete inputs and outputs through **global-memory** addresses. Our matrices reside in HBM, but requests to those addresses can also be serviced by on-chip cached copies. Data at one global address can consequently be returned by different memory levels on different accesses. Shared memory has a separate address space into which programs explicitly transfer selected data.

#### Register files and thread-resource allocation

A **register file** is on-chip storage addressed by register identifiers. Each thread's addresses, loop variables, and ordinary operands occupy registers; execution units read source registers and write destination registers. The four subpartitions together provide 65,536 32-bit registers, or 256 KiB. A thread block's (CTA's) register requirement grows with its thread count and per-thread allocation, affecting SM residency.

Program variables map to physical resources through compilation. The compiler allocates registers according to live ranges, allowing values with disjoint lifetimes to reuse resources. A resident block reserves resources according to the compiled per-thread requirement and hardware allocation granularity. Register **spills** typically place some values in thread-private **local memory**, accessed through memory instructions. Local denotes a thread-private address space backed by device memory and its applicable cache paths; spills therefore add traffic and dependency waits. [R4](#r4)

#### How a cache works

Between HBM and execution units, a GPU uses **caches** to retain copies of recently accessed or nearby data. A cache combines fast on-chip storage with lookup logic, organizing data into **cache lines**. Each line carries an address tag and validity state; aspects of access and validity are further divided into **sectors**. Hardware uses an address to locate candidate entries and compares tags to determine whether the requested data is present.

Valid data produces a **hit**, allowing that level to service the request. Absent data produces a **miss**, sending the request to the next level. Returned data can fill the cache according to its policy for subsequent reuse. Finite capacity requires **replacement or eviction** to make room for new data. Cache effectiveness therefore depends on temporal locality, spatial locality, working-set size, and access conflicts. Reusing data soon or accessing nearby data in the same line increases the opportunity to benefit from resident copies.

#### L1 and L2: two reuse scopes

**An L1 data cache resides within each SM.** Located near that SM's load/store path, it provides local caching for thread data reads. For an ordinary global load using an L1-caching policy, hardware first attempts to obtain data from L1; a hit can be serviced within the SM. L1 retains addresses and data copies managed through caching, while the program continues to access the original global-memory addresses.

**L2 cache is shared across SMs.** Requests that pass L1 reach L2, with L2 misses proceeding to HBM. After one SM first reads a weight tile, another SM requesting the same addresses may hit L2 and avoid another HBM read. L1 primarily exploits access locality within an SM; L2 provides broader cross-SM reuse. The level numbers describe cache hierarchy, while L2 remains physically distributed across the chip.

An ordinary global load with L1 caching follows this logical service process:

```text
Thread issues a global address
  -> Its SM's L1: a hit supplies the data
  -> GPU L2: an L1 miss continues here; an L2 hit supplies the data
  -> HBM controller and HBM: an L2 miss obtains data from memory
  -> Data returns to thread registers and fills caches according to policy
```

Thread addresses must also be organized into **memory transactions**. Nearby, aligned lane addresses enable **coalescing**, increasing useful bytes per transaction. Cache reuse reduces requests sent to the next level; coalescing improves transfer efficiency for the requests that remain.

Instructions determine cache policy. PTX `ld.ca` caches at levels including L1 and L2, while `ld.cg` uses L2 caching and bypasses L1. Global data coherence across SMs is established at L2, while individual SMs retain their own L1 cache state. Data publication and consumption between threads use synchronization and ordering defined by the CUDA memory model. [R4](#r4)

The instruction cache near the top of Figure 2 holds instruction streams; the L1 data cache below holds program data. In our operand-supply discussion, L1 refers to the latter.

#### L1 and shared memory: common physical storage, different management

**Shared memory (SMEM)** provides explicitly managed local storage. The kernel allocates shared addresses for tiles, arranges transfers, and determines retention and overwrite times. An ordinary global load looks up a global address in caches. Shared-memory instructions address program-allocated shared locations whose contents and lifetime are controlled by the kernel. This explicitly managed storage is also called a **scratchpad**.

Blackwell Ultra integrates L1 data/texture cache and shared memory in a combined **256 KiB** physical resource per SM. They share a capacity budget: runtime configuration selects the shared-memory carveout, the portion assigned to shared memory, while remaining resources serve caching-related functions. Target-device attributes specify available configurations and per-CTA limits. Figure 2 therefore places them in one box; kernel design separately accounts for the cached working set and explicitly buffered shared tiles. [R1](#r1), [R14](#r14), [R16](#r16)

These management styles suit different accesses. Index tables, irregular inputs, and general thread reads can benefit from automatic caching. GEMM can identify its next matrix tiles in advance and arrange stable layouts, reuse, and pipeline buffers in shared memory. Our TMA transfers target shared-memory tiles; we analyze cached input reuse at L2 and explicit staging at SMEM. Section 1.6 develops this bulk-transfer path.

Shared memory uses on-chip SRAM divided into **banks** to service accesses in parallel. Under the conventional 32-bit access model, consecutive four-byte words are distributed across 32 banks. Warp lanes accessing different banks can receive service concurrently. Different words competing for one bank within a subrequest require additional service rounds, producing a bank conflict; reads of the same word can use broadcast. Optimization here concerns **the distribution of addresses within an on-chip access**, while HBM bank behavior also involves DRAM row state and channel scheduling. Section 3.4 calculates bank mappings from byte addresses and explains why matrix layouts use swizzling. [R9](#r9)

#### HBM and memory controllers: whole-GPU capacity and external bandwidth

**HBM (High Bandwidth Memory)** uses dense stacked DRAM, supporting up to 288 GB in the full architecture. Blackwell Ultra's published memory interface comprises sixteen 512-bit interfaces, totaling 8,192 bits and providing 8 TB/s of aggregate bandwidth. The wide interface transfers many bits in parallel, while multiple internal channels and banks continually prepare data for those interfaces. [R1](#r1)

An **HBM controller** accepts on-chip requests, translates addresses into the corresponding DRAM accesses, schedules commands and transfers, and returns results toward caches and computation. Requests from multiple SMs converge here. Controllers schedule across available channels, DRAM timing constraints, and read/write directions to maintain external data flow.

Channels provide data-transfer interfaces. Each DRAM bank organizes storage into rows, activating a row into a row buffer before accessing selected columns. Subsequent accesses to the open row reuse that activation, while changing rows requires precharge and a new activation. Memory controllers schedule these operations and use concurrency across banks to cover some waiting time. Sustained HBM throughput depends on request concurrency, address distribution, row accesses, and read/write scheduling.

The storage components in Figures 1 and 2 can now be summarized by scope and management:

| Storage resource | Physical scale or organization | Contents in this GEMM | Reuse and lifetime |
|---|---|---|---|
| HBM3e | Up to 288 GB in the full architecture | Complete input and output matrices | Persistent data across kernels |
| L2 | GPU-wide cache physically distributed on chip | Cached matrix data | Determined by access locality and replacement |
| L1 data/texture cache | Per SM, sharing a combined 256 KiB physical resource with shared memory | Copies of thread-accessed data | Hardware lookup, fill, and replacement, subject to cache policy |
| Shared memory | Carved from that same physical resource | Explicitly buffered input tiles | Kernel-allocated addresses, contents, and lifetime |
| Register file | 65,536 32-bit registers per SM, totaling 256 KiB | Thread state, ordinary operands, epilogue fragments | Allocated per thread and used throughout program phases |
| TMEM | 256 KiB per SM, drawn as four 64 KiB portions | Matrix accumulators | Allocated for tensor work and retained across reduction stages |

This hierarchy provides reuse from the whole GPU down to local computation: L2 supports input reuse across SMs, L1 caches an SM's thread accesses, shared memory supports explicitly managed operand-tile reuse within a CTA, and TMEM retains partial sums throughout reduction. Registers, shared memory, and TMEM each have allocation budgets and access interfaces that the subsequent tiling design must satisfy together. [R1](#r1), [R4](#r4)

### 1.5 TMA and thread-block clusters: asynchronous transfers and cross-SM locality

#### Descriptor-driven matrix transfers

Matrix execution consumes two-dimensional or higher-dimensional data blocks. Thread-driven transfers require repeated address generation, access submission, and destination management. Ordinary loads followed by stores also occupy registers with intermediate data. As tensor execution accelerates, these supporting operations become part of the work required to supply it.

**TMA (Tensor Memory Accelerator)** is the bulk-transfer mechanism introduced with Hopper and continued in Blackwell. A **tensor map** specifies base addresses, dimensions, strides, and transfer shapes for one- to five-dimensional data blocks. Threads submit tile coordinates and destination addresses; the engine generates accesses and moves returned global-memory data into shared memory. The reverse direction transfers shared-memory data into global memory. [R4](#r4), [R6](#r6)

Two responsibilities move into the transfer mechanism: descriptor-driven address generation replaces per-element thread calculations, and the data path directly delivers payload to destination buffers. A small number of threads can supply bulk data while others retain registers and issue opportunities for computation or output processing. For FP8 GEMM, configured TMA swizzling also places data into a shared-memory layout suitable for tensor reads, connecting external access contiguity with internal bank distribution.

#### Asynchronous transaction barriers connect transfers to consumers

After submitting TMA, threads can continue independent work. Consumers need to know when the entire tile is complete, which is tracked by an **asynchronous transaction barrier**. It tracks both participating thread arrivals and completion of expected transaction bytes: threads report arrivals, transfers report completed data, and waiters proceed after both requirements are satisfied. [R4](#r4), [R6](#r6)

This separates transfer submission from waiting to consume data. A program can submit the next input batch, compute on the current batch, and wait only when subsequent data is needed. Visibility after delivery and buffer release after computation has finished reading together form the producer/consumer protocol. Section 7 develops its complete timing with three physical buffers.

#### Clusters extend sharing beyond one SM

A CTA reuses data through shared memory. When neighboring CTAs need the same matrix tile, a **thread-block cluster** groups CTAs for concurrent placement on SMs within one GPC. They can synchronize at cluster scope and access one another's shared memory through loads, stores, and atomics. This is **distributed shared memory**: data remains in each SM's local storage, with cross-SM accesses serviced by the corresponding interconnect. [R6](#r6), [R14](#r14)

This exposes locality for multi-CTA reuse. TMA multicast distributes common inputs to multiple CTA shared-memory buffers within a cluster; Blackwell dual-CTA MMA extends one matrix operation across two participating SMs. These change data distribution and compute cooperation, respectively. Kernels can select independent CTAs, cluster sharing, or larger matrix operations, then account for the resulting storage and synchronization requirements. [R4](#r4), [R5](#r5)

### 1.6 Internal connections: supplying operands to execution units

Multiple connection levels separate execution units from HBM. Internal SM paths handle register reads/writes, shared-memory accesses, and tensor operand delivery. Outside the SM, the on-chip interconnect aggregates requests, routes them to L2 or memory controllers, and returns data to destination SMs. NV-HBI joins internal communication across compute dies into the same logical GPU.

| Functional path | Connected components | Data and responsibility |
|---|---|---|
| Ordinary arithmetic | Register file → CUDA/SFU execution → register file | Thread operands and arithmetic results |
| Thread memory access | Registers ↔ LD/ST ↔ L1/shared memory; global requests continue toward L2/HBM | Ordinary load/store data and requests |
| Bulk transfer | Global-memory/L2 path ↔ TMA transfer ↔ shared memory | Descriptor-defined matrix tiles |
| Matrix path used here | Shared memory → tensor operand path → Tensor Cores ↔ TMEM | FP8 inputs and FP32 partial sums |
| Matrix-result readout | TMEM → tensor load → registers | Deliver accumulated matrix results to threads |
| Outside the SM | Multiple SMs ↔ on-chip interconnect ↔ L2 / HBM controllers | Memory requests, cached reuse, and returned data |

These paths have different capacity, port, and bandwidth budgets. Register reads require the corresponding read ports; shared-memory service depends on bank distribution; L2 and HBM handle the aggregate demand of multiple SMs. Scaling compute resources therefore also requires connections that deliver operands at the necessary rate.

#### Connecting the paths: matrix-tile input, computation, and output

We can now connect Figures 1 and 2. Suppose a CTA owns one region of the output matrix and its inputs are already in HBM. Threads use the CTA coordinates and current K interval to identify the required A and B submatrices, then submit transfers to the **TMA (Tensor Memory Accelerator)**. TMA uses base addresses, shapes, and strides from a tensor map to generate bulk accesses targeting prearranged shared-memory buffers.

Requests originate on the compute side and enter the cache and memory system. An L2 hit returns data from L2. A miss reaches an HBM controller and triggers DRAM access, after which data returns through the on-chip path into destination shared memory. TMA performs this bulk movement so that input tiles can arrive directly in shared memory, while thread registers hold coordinates and control parameters. [R6](#r6)

After completing its writes, TMA uses the corresponding completion mechanism to signal operand readiness. Threads can then submit MMA. Shared-memory descriptors specify matrix addresses and layouts, and an instruction descriptor specifies matrix shape and data types. The tensor execution path reads A and B accordingly, reuses operands in matrix multiply-accumulate work, and updates accumulators in TMEM. For an $m\times n\times k$ matrix product, each A element contributes to n output elements and each B element to m output elements. This algebraic reuse is the source of higher computational density; later sections analyze the physical transfers needed to realize it.

```text
Input:        HBM / L2 -> TMA transfer -> shared-memory operand tiles
Computation:  shared memory -> tensor operand path -> Tensor Cores
Accumulation: Tensor Cores <-> FP32 partial sums in TMEM
Output:       TMEM -> thread-register epilogue -> global stores -> L2 / HBM
```

The next input batch along K accumulates into the same output tile. Once reduction is complete, threads read the results from TMEM, perform the epilogue of scaling and format conversion, and store BF16 outputs. Inputs are reused on chip, partial sums remain on chip across many MMA operations, and HBM primarily carries inputs and final outputs.

A control path accompanies this data path and establishes buffer ownership. **Descriptors** specify operation parameters, **barriers** track participant or asynchronous-work completion, and **fences** establish the required access ordering and visibility. An input buffer passes through writable, transfer-in-progress, readable, being-consumed, and writable-again states. TMA completion permits consumption; completion of tensor operand reads permits buffer reuse. Assigning different buffers to adjacent batches creates the conditions for concurrent transfer and computation. Sections 3-7 develop this process in bytes, instructions, and time budgets.

### 1.7 Device connections: NVLink, C2C, PCIe, and networks

The preceding path lies within one logical GPU. Extending execution to a server starts by locating the data: in this GPU's HBM, in CPU memory, or in another GPU's HBM. That location determines the interfaces traversed and the transfer budget to include.

#### GPU to GPU: NVLink and NVLink Switch

**NVLink 5** provides high-speed GPU-to-GPU connectivity. Blackwell Ultra has 18 links per GPU, each with 100 GB/s bidirectional bandwidth, totaling 1.8 TB/s. **NVLink Switch** forwards data between GPU ports, connecting GPUs within a high-speed communication domain. HGX B300 contains eight GPUs; GB300 NVL72 connects 72 through NVLink Switch. [R1](#r1)

GPU port bandwidth describes one GPU's aggregate communication capability; switching topology and contention determine its use by concurrent transfers. Matrix workloads commonly organize communication through collectives: all-gather collects distributed shards, while reduce-scatter reduces data and retains the corresponding shard on each participant. Model parallelism uses these operations to connect local GPU computation.

Each GPU retains its own SMs, L2, and HBM. A cross-GPU flow enters NVLink from the sender's storage system, traverses the interconnect topology, and reaches the receiver's storage or computation path. Software organizes transfers through supported peer-memory accesses, copies, or collectives. In tensor parallelism, GPUs perform their matrix work and exchange or reduce the corresponding results, creating an outer pipeline of computation and communication. [R1](#r1), [R3](#r3)

#### CPU to GPU: C2C and PCIe

In **HGX B300**, eight B300 SXM GPUs communicate through NVLink and connect to CPU and I/O resources through the applicable host topology. A **GB300 Grace Blackwell Ultra Superchip** instead combines one Grace CPU and two Blackwell Ultra GPUs in a tightly coupled compute module. The CPU has LPDDR5X, the GPUs have HBM3e, and **NVLink-C2C (Chip-to-Chip)** connects them. [R1](#r1), [R3](#r3)

![NVIDIA Grace Blackwell Ultra Superchip showing Grace CPU, two GPUs, and surrounding memory](https://developer-blogs.nvidia.com/wp-content/uploads/2025/08/ConnectX-8-SuperNICs-png.webp)

*Figure 3. Physical GB300 Superchip components, locating the CPU, GPUs, and their respective memories. Source: NVIDIA, [Blackwell Ultra architecture article, Figure 7](https://developer.nvidia.com/blog/inside-nvidia-blackwell-ultra-the-chip-powering-the-ai-factory-era/). Image copyright NVIDIA.*

C2C enables coherent GPU access to Grace memory, with a published aggregate bidirectional bandwidth of 900 GB/s. **Cache coherence** maintains consistent views of an address across participating caches; program synchronization establishes ordering between producer writes and consumer reads. Unified addressing lets programs express shared data through addresses, while allocation, mapping, and migration policies determine physical residency.

CPU memory becomes an outer capacity tier for data not currently used in computation or for staged transfers into HBM. A GPU read from Grace memory traverses LPDDR5X, the CPU memory subsystem, C2C, and the GPU ingress path. Data placement determines which hardware an access traverses; Section 6.4 calculates this path's bandwidth bound.

**PCIe Gen 6** serves host and I/O connectivity, with a published x16 interface bandwidth of 256 GB/s aggregated over both directions. In summary, NV-HBI joins the dies of one GPU, C2C connects Grace and GPU, NVLink connects GPUs, and PCIe connects the host and I/O hierarchy. Each link's bandwidth belongs to its corresponding data path. A one-way transfer uses that direction's effective payload rate, including protocol, contention, and synchronization effects.

#### Across communication domains: networking and the complete hierarchy

A **NIC / SuperNIC (network interface)** connects compute nodes to InfiniBand or Ethernet for larger distributed executions. The complete system consequently contains multiple scales of connectivity:

| Scale | Connected resources | Path |
|---|---|---|
| Within an SM | Execution resources, registers, SMEM, and TMEM | Local operand and result paths |
| Within a GPU | SMs, L2, HBM controllers, and two compute dies | On-chip interconnect and NV-HBI |
| Between GPUs | GPUs with their own HBM | NVLink / NVLink Switch |
| CPU, GPU, and I/O | Host memory, GPUs, and peripherals | C2C / PCIe in the applicable system |
| Between communication domains | Compute nodes or larger system scopes | NIC / SuperNIC and InfiniBand / Ethernet |

The architecture diagrams can now be read as two cooperating chains. The **control chain** decomposes a kernel into CTAs, warps, and execution-pipeline work. The **data chain** delivers matrices from their storage to local buffers and execution units, then passes results to subsequent computation or communication. Component counts determine available resources; connections determine how quickly those resources can cooperate.

The remaining chapter focuses on the innermost computation loop: choose one FP8 tile within one GPU, calculate its bytes read, matrix arithmetic, and on-chip storage, and derive the required supply rate at each level. Multi-GPU and CPU-offload budgets can then extend this local model.

## 2. Fix the computation: one FP8 GEMM and one output tile

### 2.1 Numerical contract and matrix layout

Compute:

$$
D=\operatorname{round}_{\mathrm{BF16}}
\left(s_As_B\,A_{\mathrm{FP8}}B_{\mathrm{FP8}}\right).
$$

A and B use E4M3 FP8, one byte per element; matrix products accumulate in FP32; the output is BF16, two bytes per element. Tensor-wide scalar scales $s_A$ and $s_B$ are applied in the epilogue. Input quantization and prepacking take place before this GEMM.

Choose:

$$
M=20{,}480,\qquad N=8{,}192,\qquad K=8{,}192.
$$

Each CTA owns a $128\times256$ output tile and advances through K in stages of 128 positions. A is row-major and B column-major, making K contiguous in both operands. Output D is row-major, with adjacent columns contiguous within each row.

| Level | Shape | Role in this chapter |
|---|---|---|
| Full GEMM | $20{,}480\times8{,}192\times8{,}192$ | Whole-device work |
| CTA output | $128\times256$ | Independently scheduled and accumulated work |
| Software reduction stage | $128\times256\times128$ | Operand buffering and completion-tracking unit |
| MMA instruction | $128\times256\times32$ | A legal Blackwell `tcgen05` FP8 instruction shape |

The remainder of the chapter follows this same object.

### 2.2 From an element address to a two-dimensional transfer

Let CTA coordinates be $(p,q)$ and the current reduction stage be $j$. The required regions are:

$$
A_j=A[128p:128(p+1),\,128j:128(j+1)],
$$

$$
B_j=B[128j:128(j+1),\,256q:256(q+1)].
$$

With one-byte FP8 inputs, local A element $(i,k)$ has byte address:

$$
\operatorname{addr}_A(i,k)
=A_{\mathrm{base}}+(128p+i)K+(128j+k).
$$

For column-major B, local element $(k,n)$ has address:

$$
\operatorname{addr}_B(k,n)
=B_{\mathrm{base}}+(256q+n)K+(128j+k).
$$

The A stage consists of **128 segments of 128 consecutive bytes**. The B stage consists of **256 segments of 128 consecutive bytes**. Successive segments are separated by an 8,192-byte global-memory stride.

The input volume per stage is:

$$
Q_A=128\times128=16\ \mathrm{KiB},
\qquad
Q_B=256\times128=32\ \mathrm{KiB}.
$$

TMA moves these two strided global windows into on-chip layouts suitable for matrix-instruction consumption.

## 3. HBM → L2 → TMA: how operands reach shared memory

### 3.1 Tensor maps move address generation into the copy engine

![NVIDIA TMA address-generation diagram showing a tensor descriptor and coordinates producing multidimensional accesses](https://developer-blogs.nvidia.com/wp-content/uploads/2022/03/TMA-Address-Generation-via-Copy-Descriptor-625x238.jpg)

*Figure 4. TMA address generation from a tensor descriptor and coordinates. Source: NVIDIA, [Hopper architecture article](https://developer.nvidia.com/blog/nvidia-hopper-architecture-in-depth/). Multidimensional address generation and tile movement are extracted from per-thread load/store sequences. Image copyright NVIDIA.*

A TMA tensor map records the global base address, dimensions, byte strides, element type, transfer box, and destination swizzle. The producer supplies the current coordinates and shared-memory destination; the engine expands the described accesses.

Our two-dimensional tensor maps use K as the contiguous dimension:

| Field | A | Physical view of B |
|---|---|---|
| Global dimensions, contiguous first | `[K, M]` | `[K, N]` |
| Outer byte stride | `K = 8192` | `K = 8192` |
| Tile box | `[128, 128]` | `[128, 256]` |
| Current coordinates | `[128j, 128p]` | `[128j, 256q]` |
| Transfer volume | 16 KiB | 32 KiB |

Tensor maps provide two benefits. A small amount of control work describes a substantial transfer, reducing address-generation and issue overhead. Payload data also lands directly in SMEM, preserving thread registers for control and post-processing. In deeply pipelined kernels, reducing temporary-register demand helps maintain useful residency. [R4](#r4), [R6](#r6)

For a fixed-shape GEMM, CTAs can reuse the A/B tensor maps while each producer updates tile coordinates and the destination stage. Descriptor preparation is thus separated from repeated mainloop transfers.

### 3.2 L2 hits and HBM misses have different service behavior

TMA issues global-memory read requests targeting shared memory. This section analyzes the bulk L2-to-SMEM path; Section 1.4 explains L1 caching for ordinary thread loads. An L2 hit returns data through the on-chip fabric. A miss continues to the HBM controller, and the resulting DRAM data is delivered to the destination SM. Three quantities describe this path:

- **Request completion latency:** time from submission until the corresponding data is complete and consumable.
- **Steady-state bandwidth:** bytes delivered per second under sustained requests.
- **Concurrency requirement:** requests and bytes kept in flight to cover latency.

Tile readiness additionally requires all its transfers to complete with the required visibility. First consider individual requests: for sustained bandwidth $B$, with $L$ approximating their mean residence time along this path, the bandwidth–delay product gives the required aggregate in-flight volume:

$$
Q_{\mathrm{flight}}\gtrsim BL.
$$

For example, 8 TB/s with an assumed 500 ns latency requires about 4 MB in flight. These requests are distributed across SMs, CTAs, and memory queues. High bandwidth therefore depends on sufficient, well-distributed request concurrency.

HBM channel/bank parallelism, L2 hits, transaction utilization, and on-chip contention all affect the effective service time of the same instruction sequence. Measuring DRAM bytes and L2 traffic separately reveals where reuse occurs.

### 3.3 TMA deposits 48 KiB into one stage

Allocate three physical stages, each containing 16 KiB for A and 32 KiB for B:

```text
stage 0: A0 [16 KiB] | B0 [32 KiB]
stage 1: A1 [16 KiB] | B1 [32 KiB]
stage 2: A2 [16 KiB] | B2 [32 KiB]

Total operand buffering: 3 x 48 KiB = 144 KiB
```

The producer first acquires a reusable stage, then configures its full barrier for **49,152 expected bytes**. The A and B TMA transfers jointly satisfy this completion accounting. A successful wait makes the completed generation of operands available to its consumer.

Readiness combines participant-arrival accounting with completion of the expected asynchronous transaction bytes. This event advances the dependency from "the request has been issued" to "the consumer's complete operand tile has arrived." [R4](#r4), [R7](#r7)

### 3.4 Shared-memory swizzling: from capacity to delivery bandwidth

Once operands reach SMEM, distributing concurrent reads across banks becomes important. Think of a bank as one shared-memory service path: low address bits select the bank that supplies a word. Requests spread across banks can receive parallel service.

NVIDIA's conventional shared-memory model has 32 banks, with successive 32-bit words assigned to successive banks. For byte address $a$, conventional 32-bit access maps as:

$$
\operatorname{bank}(a)=\left\lfloor a/4\right\rfloor\bmod32.
$$

Bank 0 therefore stores words at byte ranges 0–3, 128–131, 256–259, and so on. Bank 1 stores 4–7, 132–135, and so on. The 32 banks describe the parallel partition count; each bank contains many words. [R9](#r9)

Three examples explain a warp-wide 32-bit shared load:

| Byte address requested by lane $t$ | Bank distribution | Service behavior |
|---|---|---|
| $4t$ | Lanes 0–31 map to banks 0–31 | 32 distinct words distributed across 32 banks |
| $128t$ | All map to bank 0 at different addresses | One bank services 32 distinct words |
| Address 0 for every lane | All request the same word | Same-address read broadcast |

Four one-byte FP8 values fit in a 32-bit word. Actual bank behavior depends on load width, thread addresses, and hardware subrequest decomposition. Wide vector instructions may split into multiple subrequests, with conflicts evaluated within the applicable subrequest. Same-address writes require defined program-level concurrency semantics.

Now apply this model to the reason our tile uses swizzling:

Our K-contiguous rows are 128 bytes long. Consider eight rows, reading the first 16 bytes from each: 32 words in total. In a direct row-major layout, row starts differ by 128 bytes, exactly one cycle across all 32 banks:

$$
\operatorname{bank}(r,c)
=\left\lfloor\frac{128r+c}{4}\right\rfloor\bmod32.
$$

Each row's first four words target banks 0–3, creating eight-way contention.

A layout illustrating a 128-byte swizzle divides each row into eight 16-byte chunks and permutes the chunk index with the low three row bits within each 1,024-byte region:

$$
\operatorname{offset}(r,c)
=128r+16\left(\left\lfloor c/16\right\rfloor
\mathbin{\mathrm{XOR}}(r\bmod8)\right)+(c\bmod16).
$$

| Row | Original banks for the first 16 B | Permuted banks for the same logical data |
|---:|---|---|
| 0 | 0–3 | 0–3 |
| 1 | 0–3 | 4–7 |
| 2 | 0–3 | 8–11 |
| 3 | 0–3 | 12–15 |
| 4 | 0–3 | 16–19 |
| 5 | 0–3 | 20–23 |
| 6 | 0–3 | 24–27 |
| 7 | 0–3 | 28–31 |

This ordinary shared-load example illustrates bank distribution. Actual tensor access groups follow the instruction's matrix-layout rules; implementations express the matching TMA swizzle, SMEM descriptor, and CUTLASS/CuTe layout together. [R4](#r4), [R5](#r5)

Global transaction efficiency and SMEM bank distribution are separate layout objectives. TMA connects them: fetch in a global pattern that uses memory transactions efficiently, then deposit into the local arrangement expected by computation.

## 4. Shared memory → Tensor Cores: how computation receives operands

### 4.1 MMA issue carries control information in registers

When operands are ready, an elected thread issues MMA to the tensor engine. The Blackwell shared/shared path used here has the following main controls:

| Control object | Reference contract | Information conveyed |
|---|---|---|
| A SMEM descriptor | 64 bits | A address, leading/stride offsets, swizzle |
| B SMEM descriptor | 64 bits | B address, leading/stride offsets, swizzle |
| Instruction descriptor | 32 bits | M/N, input/accumulator types, layout, operation mode |
| Accumulator address | TMEM address | Destination region to update |
| Initial accumulation control | Instruction predicate | Initial write or continued accumulation |

In the `tcgen05` descriptor contract, shared addresses and relevant offsets are encoded at 16-byte granularity. For `M=128, N=256`, shape fields use `M >> 4` and `N >> 3`; separate fields select FP8 input and FP32 destination types. [R4](#r4)

These controls tell the matrix engine **where to read, how to interpret the layout, how much work to execute, and where to accumulate**. The payload remains in SMEM and the accumulated state remains in TMEM, leaving relatively compact control state in the issuing thread.

### 4.2 How much arithmetic one instruction organizes

The reference instruction performs:

$$
D_{128\times256}
\leftarrow
A_{128\times32}B_{32\times256}
+D_{128\times256}.
$$

For one output element, the mathematical update is:

$$
D_{ij}\leftarrow D_{ij}+\sum_{k=0}^{31}A_{ik}B_{kj},
\qquad 0\le i<128,\quad 0\le j<256.
$$

Viewed from the outputs, 32,768 positions each accumulate 32 products. Viewed from the inputs, those outputs share the same A/B data. A TMEM region represents the accumulated tile, with the submitting thread identifying the work through descriptors and addresses. Software thread count, output-element count, and internal multiply-add count therefore follow thread organization, instruction shape, and reduction length, respectively.

Each update contains:

$$
128\times256\times32=1{,}048{,}576\ \mathrm{MAC},
$$

$$
F_{\mathrm{MMA}}=2{,}097{,}152\ \mathrm{FLOPs}.
$$

Mathematically, this is a sequence of 32 outer products along K. Each A value participates in 256 output-column updates; each B value participates in 128 output-row updates. The tensor execution path's operand distribution and reuse convert this matrix structure into hardware work.

Three granularities are useful:

1. **Arithmetic:** one multiply-add updates one scalar partial sum.
2. **Instruction:** one MMA submits a matrix update implemented by pipelined hardware.
3. **Scheduling:** one CTA owns an output tile's accumulated state, and an SM executes its instruction stream.

Within the selected Blackwell single-CTA, non-`.ws`, dense FP8 instruction family, the smallest legal logical shape is `64 × 8 × 32`, or 32,768 FLOPs. Our example selects the larger `128 × 256 × 32` shape to submit more work per instruction. [R4](#r4)

### 4.3 Logical inputs and on-chip reuse: 12 KiB supports about 2.1 million FLOPs

The unique A/B elements required by one reference MMA total:

$$
Q_{\mathrm{MMA}}=128\times32+32\times256
=12{,}288\ \mathrm{bytes}=12\ \mathrm{KiB}.
$$

Its input reuse intensity is:

$$
I_{\mathrm{MMA}}
=\frac{2\times128\times256\times32}
{128\times32+32\times256}
=170.67\ \mathrm{FLOP/B}.
$$

If every scalar multiply-add independently obtained its two one-byte inputs, logical input demand would total 2 MiB. Fully reusing the matrix tile's inputs reduces the unique input set to 12 KiB, a ratio of about 170.67.

This counts **useful input bytes required by the algorithm**. Actual SMEM transactions, internal operand forwarding, format handling, and additional bank-conflict service depend on the instruction and implementation. Subsequent 48 KiB/stage and on-chip supply budgets use useful payload as their baseline. Hardware validation should compare actual bytes at each boundary with that baseline separately.

This is central to Tensor Core arithmetic density: many products share the same A/B operands, while many additions reuse the same on-chip partial sums.

### 4.4 From one MMA to one K stage

Our software stage covers 128 K positions. The reference implementation issues four MMAs at offsets `0, 32, 64, 96`, updating the same accumulator:

$$
D\leftarrow D+
A_{:,0:32}B_{0:32,:}+
A_{:,32:64}B_{32:64,:}+
A_{:,64:96}B_{64:96,:}+
A_{:,96:128}B_{96:128,:}.
$$

These operations consume 48 KiB and perform 8,388,608 FLOPs. Consecutive MMAs from the same warp, with the same CTA group, accumulator address, and shape, preserve the accumulator dependencies specified by PTX's pipelined ordering. The issuer can submit the sequence and observe completion at the required synchronization boundary. [R4](#r4)

Blackwell also supports dual-CTA MMA through `cta_group::2`: two participating SMs cooperate on a larger matrix operation. This extends operand reuse and execution scope to a CTA pair; cluster/TMA multicast can further change on-chip traffic. We retain the single-CTA path here to make every byte count and lifetime explicit. A multi-CTA implementation enlarges the tile and accounts for the two SMEM and TMEM resource budgets. [R1](#r1), [R5](#r5)

## 5. Tensor Cores → TMEM → output: retaining partial sums on chip

### 5.1 One accumulator spans the entire K loop

Each CTA's FP32 output accumulator occupies:

$$
S_D=128\times256\times4=131{,}072\ \mathrm{bytes}
=128\ \mathrm{KiB}.
$$

With K equal to 8,192 and stages of 128, this accumulator persists across 64 stages and 256 reference MMA updates. Its lifetime runs from the first product through the final reduction.

The first MMA can use the initial-accumulation control to generate its initial result directly. Subsequent MMAs read and update the current partial sum. Initialization is thus integrated into matrix execution, and accumulation stays on chip throughout the mainloop.

![NVIDIA PTX Tensor Memory lane-column organization and address format](https://docs.nvidia.com/cuda/parallel-thread-execution/_images/tensor-memory-layout.png)

*Figure 5. Blackwell Tensor Memory organization. Source: NVIDIA, [PTX ISA: Tensor Memory](https://docs.nvidia.com/cuda/parallel-thread-execution/index.html#tensor-memory). Each cell is 32 bits; addresses encode a lane and a column. The illustrated address space contains 128 rows and 512 columns. Allocation capacity follows the Ultra SM budget in Figure 2. Image copyright NVIDIA.*

In this reference contract, TMEM allocation is column-based, in power-of-two sizes of at least 32 columns. For our 128-row FP32 tile, 256 columns correspond to 128 KiB. The three SMEM operand stages use 144 KiB; the TMEM accumulator uses a separate 128 KiB resource. Their limits enter residency accounting separately. [R4](#r4), [R8](#r8)

### 5.2 Why dedicated accumulator storage matters

Each CTA performs 536,870,912 FLOPs. Writing and rereading a 128 KiB partial sum at every stage would create substantial repeated traffic and dependencies across 64 stages. TMEM holds this state close to tensor execution and reuses it through the entire mainloop.

Register pressure provides another perspective. The output tile contains 32,768 FP32 values. Materializing all of them simultaneously across 128 threads would require 256 32-bit values per thread for output data alone. Retaining complete accumulators in TMEM leaves ordinary registers available for addressing, scheduling, and the active epilogue fragment.

### 5.3 The epilogue retrieves results in strips

After final MMA completion, tensor loads retrieve results from TMEM. One reasonable organization processes 64 output columns at a time:

| One epilogue strip | Quantity |
|---|---:|
| FP32 accumulated values | $128\times64=8{,}192$ |
| Data retrieved from TMEM | 32 KiB |
| Values per thread when evenly divided across 128 threads | 64 |
| Converted BF16 output | 16 KiB |
| Strips per complete tile | 4 |

Threads apply the combined scale, convert the strip to BF16, and store it with a coalesced output layout. The tensor-load thread/lane mapping, register rearrangement, and contiguous-column global stores jointly determine epilogue efficiency. CUTLASS/CuTe copy atoms and layouts express these mappings. [R5](#r5), [R8](#r8)

A CTA ultimately writes 64 KiB of BF16 output once. Its larger FP32 partial sums stay on chip during computation, and output conversion occurs at the end.

## 6. Derive throughput from execution units and frequency

First fix the accounting convention. **GPU peaks are a set of throughput metrics tied to execution paths and operation modes**: ordinary FP32 FMA, dense FP8 tensor MMA, and sparse tensor MMA have their own work definitions and cycle rates. The matrix example below uses dense FP8 Tensor Core throughput, with ordinary arithmetic treated separately.

#### Accounting for throughput across the two execution resources

A CUDA Core FP32 FMA peak describes ordinary single-precision multiply-add throughput; a dense FP8 Tensor Core peak describes dense FP8 matrix multiply-accumulate. FP8 inputs with FP32 accumulation still belong to the corresponding FP8 tensor mode. Our GEMM's matrix ceiling uses that tensor throughput, while ordinary work such as the epilogue contributes its own execution time.

Overlapping pipelines advance their work during the same interval. Actual throughputs over a common interval can be added under an explicit operation-counting convention. Replacing those rates with the sum of both peaks requires both paths to remain fully utilized throughout that interval.

Consider hypothetical peaks of **100 TFLOPS** for the tensor path and **10 TFLOPS** for ordinary arithmetic. Assume independent work, concurrent execution, and sufficient supply. TFLOP measures work; TFLOPS measures work per second. These illustrative numbers explain the accounting:

- **Unbalanced work:** 100 TFLOP of matrix work and 1 TFLOP of ordinary arithmetic require 1 second and 0.1 second, respectively. Concurrent execution takes 1 second, with CUDA Cores idle for the remaining 0.9 seconds; aggregate throughput is **101 TFLOPS**.
- **Both paths continuously saturated:** keep matrix work at 100 TFLOP but increase ordinary arithmetic to 10 TFLOP. Both paths require 1 second and can finish concurrently. Aggregate throughput is **110 TFLOPS**, equal to the sum of their peaks.

Actual throughputs measured over the same interval add; simultaneously attaining both peaks is a special case. Ordinary work dependent on matrix results must also respect its start-time dependencies.

Suppose a mixed kernel performs $F_{\mathrm{tensor}}$ matrix FLOPs and $F_{\mathrm{CUDA}}$ FLOPs applicable to the selected ordinary floating-point mode. If their path-specific peaks are $P_{\mathrm{tensor}}$ and $P_{\mathrm{CUDA}}$, an ideal compute-time lower bound is:

$$
T_{\mathrm{compute}}\ge
\max\left(
\frac{F_{\mathrm{tensor}}}{P_{\mathrm{tensor}}},
\frac{F_{\mathrm{CUDA}}}{P_{\mathrm{CUDA}}}
\right).
$$

The maximum is the time still required under complete overlap. Dependencies, shared-resource contention, and pipeline startup/drain can increase elapsed time; sequential phases accumulate their execution times. Address integer arithmetic, special functions, and data movement require their own throughput and dependency accounting. Mixed-kernel performance therefore depends on work composition and achievable overlap rather than a direct sum of independently measured peaks.

### 6.1 Establish the cycle budget of one SM

Suppose an instruction performs $F_{\mathrm{inst}}$ FLOPs and has a sustainable SM-level acceptance interval of $I$ cycles. Its work rate is:

$$
r_{\mathrm{SM}}=\frac{F_{\mathrm{inst}}}{I}
\quad \mathrm{FLOP/cycle/SM}.
$$

Let $L$ denote issue-to-completion latency. Pipelining allows different internal operations to occupy different stages simultaneously, so steady-state throughput depends on acceptance interval and resource contention. Instruction pipeline rules and available work determine how dependencies affect subsequent issue.

For an explicitly defined accounting set, multiple instruction streams can be counted using the rates attained **while running together** on the SM:

$$
r_{\mathrm{SM}}=\sum_j\lambda_jF_j.
$$

$\lambda_j$ is the sustained instructions per SM cycle for class $j$ in that mixed execution state, and $F_j$ is its FLOP count. All $\lambda_j$ values must jointly satisfy issue, execution, and storage-resource constraints. Mixed-precision accounting should identify its work composition; the FP8 peak calculation below includes only the corresponding tensor instruction set.

### 6.2 Scale from an SM to the GPU

For a selected execution path and operation mode, the whole-device peak model is:

$$
P_{\mathrm{GPU}}
=N_{\mathrm{SM}}\,r_{\mathrm{SM}}\,f_{\mathrm{SM}}.
$$

For our FP8 tensor mode, when a source specifies per-Tensor-Core cycle throughput, use:

$$
P_{\mathrm{GPU}}
=N_{\mathrm{SM}}N_{\mathrm{TC/SM}}
r_{\mathrm{TC}}f_{\mathrm{SM}}.
$$

Choose a consistent accounting scope: SM-level or Tensor-Core-level throughput. Convert MACs to FLOPs by counting two operations per multiply-add.

For comparison, under the ideal assumption of one FP32 FMA accepted per CUDA Core per cycle, ordinary FP32 arithmetic has peak:

$$
P_{\mathrm{CUDA,FP32}}
=N_{\mathrm{SM}}N_{\mathrm{CUDA/SM}}\,2f_{\mathrm{SM}}.
$$

Using the full architecture's 160 SMs, 128 CUDA Cores per SM, and an assumed 1.9 GHz gives 77.824 TFLOPS. This describes the ordinary FP32 FMA path. The frequency table below describes the assumed dense FP8 tensor path; the metrics characterize different work capabilities.

For the **analytical assumption** $r_{\mathrm{SM}}=16{,}384$ FLOP/cycle, frequency sensitivity across 160 SMs is:

| SM clock | Assumed cycle throughput | Theoretical rate |
|---:|---:|---:|
| 1.8 GHz | 16,384 FLOP/cycle/SM | 4.719 PFLOPS |
| 1.9 GHz | Same | 4.981 PFLOPS |
| 2.0 GHz | Same | 5.243 PFLOPS |

Under this assumption, a 2,097,152-FLOP instruction has a 128-cycle SM-level steady-state interval. This connects work per instruction, work per cycle, and clock cycles per second. Device analysis replaces these assumptions with documented or measured values for the target mode.

### 6.3 Turn Blackwell Ultra's FP8 peak into a local supply requirement

The Blackwell Ultra architecture article publishes a 5 PFLOPS dense FP8 ceiling. Normalizing over the full model's 160 SMs and 640 Tensor Cores gives:

$$
P_{\mathrm{SM}}=\frac{5\times10^{15}}{160}
=31.25\ \mathrm{TFLOPS},
$$

$$
P_{\mathrm{TC}}=\frac{5\times10^{15}}{640}
=7.8125\ \mathrm{TFLOPS}.
$$

These rates translate directly into a mainloop budget:

$$
T_{\mathrm{stage,compute}}
=\frac{8{,}388{,}608}{31.25\times10^{12}}
=268.44\ \mathrm{ns}.
$$

For each SM to sustain its share of peak FP8 throughput, this kernel must deliver another 48 KiB of operands every **268.44 ns**, while keeping accumulator execution moving.

The important result is a supply requirement: **higher arithmetic throughput consumes tiles faster and tightens the delivery cadence demanded of both on-chip and off-chip data paths.**

### 6.4 Extend the bandwidth model to CPU memory

When the GPU reads Grace memory, sustained supply is constrained by the slowest of LPDDR5X, the directional C2C path, and GPU ingress:

$$
B_{\mathrm{remote}}
\le\min\left(
B_{\mathrm{LPDDR}},
B_{\mathrm{C2C,direction}},
B_{\mathrm{GPU\ ingress}}
\right).
$$

Hot operands repeatedly used in high-throughput GEMM benefit from progressive localization in HBM, L2, and SMEM. CPU memory supplies additional capacity, and C2C sets the transfer budget for accessing it.

## 7. Overlap load and compute through asynchronous engines

#### Overlapping ordinary arithmetic, matrix operations, and transfers

CUDA Cores and Tensor Cores are distinct execution resources. They can overlap within the same SM when their work is independent and its dependencies are satisfied. In our asynchronous matrix path, the tensor engine advances `tcgen05` MMA after submission while threads can execute ordinary instructions independent of that MMA's result. TMA can also fetch inputs into another shared-memory buffer concurrently. [R4](#r4)

**Instruction issue** submits work to an execution path, whereas **operation execution** may continue over multiple cycles. A thread can submit matrix work i and subsequently issue independent ordinary arithmetic j, allowing their execution intervals to overlap, then wait for the appropriate completion condition before consuming i's result. This concerns concurrent execution intervals; which instructions one warp can issue in the same cycle is an issue-capacity question.

The instruction-level basis is NVIDIA PTX's [tcgen05 asynchronous-operation and completion model](https://docs.nvidia.com/cuda/parallel-thread-execution/index.html#tcgen05-memory-consistency-model): `tcgen05.mma` is asynchronous, with completion tracked through `tcgen05.commit` and mbarriers. The [Colfax UMMA/TMEM tutorial](https://research.colfax-intl.com/cutlass-tutorial-writing-gemm-kernels-using-tensor-memory-for-nvidia-blackwell-gpus/) further explains how single-thread submission and separate TMEM decouple MMA from ordinary CTA execution. [R4](#r4), [R8](#r8)

A steady-state tiled pipeline can distribute work as follows:

| Resource during the same time window | Work in progress | Condition permitting overlap |
|---|---|---|
| Tensor Cores | Current stage's matrix multiply-accumulate | Current operands are ready and accumulators allocated |
| CUDA arithmetic resources | Later-stage addresses, coordinates, or other independent arithmetic | Register inputs are ready and independent of the current MMA result |
| TMA | Later-stage input transfer | Destination buffer is writable and transfer submitted |
| Warp scheduler | Subsequent instruction issue and completion handling | Ready warps and available execution pipelines exist |

In an attention pipeline, Tensor Cores can compute the next matrix tile while ordinary arithmetic and SFUs process softmax for a completed tile. This overlap uses different execution resources on different data tiles. [R11](#r11)

Issue capacity, data dependencies, and memory supply jointly determine concurrency. Whether both paths simultaneously reach their independently measured peaks requires measurements for the actual kernel; Section 6's 100/10 TFLOPS example only explains accounting. The producer/consumer ordering below specifies when operands can be read and when buffers can be reused.

### 7.1 Rotate ownership across three stages

Assign TMA work to a producer, tensor submission to an MMA issuer, and final output to epilogue threads. Logical stage $i$ uses:

$$
s=i\bmod3,\qquad
g=\left\lfloor i/3\right\rfloor.
$$

$s$ selects the physical buffer; $g$ identifies successive generations of its use. Logical iterations advance along K while three physical buffers are reused cyclically. Implementations track each handoff through barrier phases consistent with their initialization convention, allowing waiters to identify completion of the current generation. Each stage has dependencies in two directions:

- **Full:** TMA has delivered this generation of A/B, making it consumable.
- **Empty:** tensor reads from this generation have finished, making the buffer reusable.

```mermaid
sequenceDiagram
    participant P as Producer
    participant T as TMA
    participant I as MMA issuer
    participant X as Tensor engine
    P->>P: Acquire empty stage s
    P->>T: Expect 49152 bytes and issue A and B loads
    T-->>I: Full barrier completes
    I->>X: Issue four reference MMAs
    I->>X: Commit completion tracking
    P->>T: Load another empty stage
    X-->>P: Stage s released after consumption
    X-->>I: Final accumulator completion
    I->>I: TMEM load and epilogue
```

*Figure 6. Operand readiness and storage release form two synchronization directions. Arrows represent completion dependencies; TMA and tensor execution can advance concurrently.*

### 7.2 Three ordering relationships protect different state

| Dependency | Mechanism | Protected state |
|---|---|---|
| TMA writes → MMA reads | Transfer-completion barrier and applicable visibility/ordering rules | Current A/B tile |
| MMA reads → next SMEM overwrite | Tensor completion followed by stage release | Shared-buffer lifetime |
| MMA updates → epilogue TMEM reads | Final tensor completion and tensor-load wait | Final accumulators and loaded register values |

In the Blackwell instruction model, `tcgen05.commit` associates prior tensor operations with mbarrier completion tracking. `tcgen05.wait` observes completion of the corresponding tensor loads/stores. Cross-thread and cross-proxy handoffs use the tensor fences, proxy fences, and barriers specified by PTX. [R4](#r4)

The producer can fill stages 1 and 2 while tensor execution consumes stage 0. Control threads wait at actual data or storage-ownership dependencies, creating overlapping chains of requests.

### 7.3 Separate service time, latency, and prefetch distance

Start with a simplified two-engine model: each iteration occupies one fixed-duration transfer stage and one compute stage, taking $T_L$ and $T_C$, respectively. Temporarily omit additional request startup, internal pipeline latency, and synchronization overhead. Let $J$ be the total logical iteration count, 64 here; three physical buffers are reused cyclically. With sufficient buffering and concurrently operating engines:

$$
T_{\mathrm{pipe}}
\approx T_L+T_C+(J-1)\max(T_L,T_C).
$$

This captures the basic fill, steady-state, and drain relationship, with the slower service stage setting the cadence. Real engines also have submission-to-consumption latency: the first arrival affects startup, while in-flight capacity and prefetch distance determine whether subsequent work maintains the cadence. With readiness latency $L_{\mathrm{ready}}$ and target iteration interval $T_{\mathrm{iter}}$, prefetch distance $d$ also needs approximately:

$$
dT_{\mathrm{iter}}\gtrsim L_{\mathrm{ready}}.
$$

A 268.44 ns target interval and an assumed 500 ns readiness latency require about two iterations of lookahead. A simple ring uses the current compute stage plus two prefetched stages: three buffers totaling 144 KiB. The two-iteration lead provides about 536.87 ns of coverage.

Three stages use 144 KiB. Their actual latency coverage depends on cache hit/miss behavior and concurrency. Stage count is therefore jointly determined by bandwidth, latency, and residency.

### 7.4 Pipelining and data reuse solve different supply problems

Dividing 8 TB/s of HBM bandwidth evenly across 160 active SMs gives an accounting share of 50 GB/s per SM. Delivering 48 KiB requires:

$$
T_{\mathrm{stage,HBM}}
=\frac{49{,}152}{8\times10^{12}/160}
=983.04\ \mathrm{ns}.
$$

Relative to the 268.44 ns compute budget, raw HBM supply is about 3.66× slower. Asynchronous pipelining overlaps transfer waits with computation; cross-CTA L2 reuse reduces bytes that actually cross the HBM boundary. Together, these mechanisms can keep tensor execution continuously supplied.

## 8. Scale from one SM to 160 SMs

### 8.1 Create independent CTAs along the output dimensions

The matrix produces:

$$
N_{\mathrm{CTA}}
=\frac{20{,}480}{128}\frac{8{,}192}{256}
=160\times32=5{,}120.
$$

Each CTA owns its output accumulator and completes 64 K stages. A simplified one-active-CTA-per-SM model gives exactly 32 complete waves:

$$
\frac{5{,}120}{160}=32.
$$

Each CTA contributes:

$$
F_{\mathrm{CTA}}=64\times8{,}388{,}608
=536{,}870{,}912\ \mathrm{FLOPs}.
$$

At 31.25 TFLOPS/SM, one CTA's compute budget is 17.180 microseconds; 32 ideal waves take 549.76 microseconds. This agrees with the whole-device equation:

$$
T_{\mathrm{compute}}
=\frac{2MNK}{5\times10^{15}}
=549.76\ \mathrm{\mu s}.
$$

The hierarchy assigns control and fragments to threads, independent outputs to CTAs, and large-scale parallel execution to SMs and the GPU.

### 8.2 CTA ordering determines which data remains in L2

The 32 CTAs across an output-tile row share A; the 160 CTAs down an output-tile column share B. Traversal order places related work near each other in time, influencing whether reused operands remain in L2.

For example, traversing N within a small group of M tiles can share recently used B while controlling the A working set. A persistent scheduler instead continues assigning output tiles to a fixed set of resident CTAs. The effective policy depends on L2 capacity, concurrent CTAs, and access distribution across the two compute dies. [R5](#r5)

Cluster multicast further distributes the same data to multiple CTA shared buffers. Count each physical boundary separately: one upper-level read may serve multiple destinations, while each destination SMEM still holds the tile it consumes.

### 8.3 Full traffic accounting reveals the next bottleneck

| Whole GEMM | Value |
|---|---:|
| Useful work | 2,748,779,069,440 FLOPs |
| A read once | 160 MiB |
| B read once | 64 MiB |
| BF16 D written once | 320 MiB |
| Ideal HBM traffic | 544 MiB |
| Ideal HBM arithmetic intensity | 4,818.82 FLOP/B |
| Ideal HBM service time at 8 TB/s | 71.30 microseconds |
| Full-architecture compute time at 5 PFLOPS | 549.76 microseconds |
| HGX B300 product compute time at 4.5 PFLOPS | 610.84 microseconds |

The ideal HBM service time is well below compute time, leaving room to approach the arithmetic ceiling. Sufficient cross-CTA reuse is the implementation requirement.

If every CTA fetches independently, A is read 32 times and B 160 times:

$$
160\ \mathrm{MiB}\times32+
64\ \mathrm{MiB}\times160
=15\ \mathrm{GiB}.
$$

Including output stores, the HBM ceiling is approximately 1.337 PFLOPS. Within the 549.76-microsecond ideal compute budget, total DRAM traffic must stay below about 4.40 GB.

Even when L2 removes many HBM rereads, on-chip paths must still deliver 15 GiB of useful CTA inputs. For this decomposition without multicast, required aggregate useful-input delivery is:

$$
B_{\mathrm{onchip,required}}
=\frac{15\ \mathrm{GiB}}{549.76\ \mathrm{\mu s}}
\approx29.30\ \mathrm{TB/s}.
$$

This is a useful-payload requirement; real interfaces also handle the service overhead of transactions and layouts. The measurable questions are whether L2, the on-chip fabric, and SMEM can deliver these useful bytes, and how much traffic each actually handles. SMEM writes and reads also require separate interface accounting. Larger tiles, supported multi-CTA MMA, and multicast change reuse and traffic at these boundaries.

### 8.4 Optimize capacity, bandwidth, and parallelism together

Operand stages, TMEM accumulators, thread registers, and epilogue buffers jointly constrain residency:

$$
N_{\mathrm{resident}}
\le\min\left(
\left\lfloor\frac{S_{\mathrm{SMEM}}}{S_{\mathrm{CTA}}}\right\rfloor,
\left\lfloor\frac{R_{\mathrm{SM}}}{R_{\mathrm{CTA}}}\right\rfloor,
\text{TMEM limits},
\text{warp/block/cluster limits}
\right).
$$

Larger M/N tiles generally improve input reuse while enlarging accumulators. More stages increase lookahead while consuming SMEM. Split-K increases parallelism while adding partial-sum reduction. The optimum balances these effects jointly.

## 9. Close the architecture model with measurement

### 9.1 Establish an independent ceiling at each boundary

For actual traffic $Q_\ell$ crossing boundary $\ell$, define:

$$
I_\ell=\frac{F}{Q_\ell},
$$

$$
P\le\min\left(
P_{\mathrm{tensor}},
B_{\mathrm{HBM}}I_{\mathrm{HBM}},
B_{\mathrm{L2}}I_{\mathrm{L2}},
B_{\mathrm{SMEM}}I_{\mathrm{SMEM}},
P_{\mathrm{issue}},
P_{\mathrm{epilogue}}
\right).
$$

Every performance term here uses the same GEMM matrix-work count $F$ as its numerator. $P_{\mathrm{issue}}=F/T_{\mathrm{issue}}$ and $P_{\mathrm{epilogue}}=F/T_{\mathrm{epilogue}}$ convert the service time required to submit the matrix work and to process its outputs into comparable GEMM throughput bounds. Dependent phases that cannot overlap further increase elapsed time.

At the full model's 5 PFLOPS and 8 TB/s, the HBM ridge point is:

$$
I^*=\frac{5\times10^{15}}{8\times10^{12}}
=625\ \mathrm{FLOP/B}.
$$

Our CTA stage has 170.67 FLOP/B, whereas ideal whole-matrix reuse gives 4,818.82 FLOP/B. That difference quantifies the value of cross-CTA reuse. Roofline translates it into a byte budget that hardware counters can test. [R12](#r12)

### 9.2 Organize experiments along the data path

| Target | Experiment or metric | Architectural question |
|---|---|---|
| HBM | Contiguous working set larger than L2; measured DRAM bytes/s | External supply ceiling |
| L2 reuse | Vary CTA order and working set; record L2 and DRAM traffic | How much of the 15 GiB demand reaches HBM? |
| TMA and staging | Hold tile fixed, sweep stage count; observe waits and resources | Does lookahead cover readiness latency? |
| SMEM layout | Compare supported layouts/swizzles and shared-access behavior | Bank distribution and on-chip delivery |
| Tensor execution | Large aligned GEMM in the same FP8 mode; tensor activity | Sustained throughput of the selected arithmetic path |
| Epilogue | Analyze tensor loads, conversion, and output traffic | Does the 320 MiB output become critical? |
| Frequency and power | Record steady-state clocks, power, and temperature | Conversion from cycles to work per second |

Nsight Systems exposes timelines; Nsight Compute exposes supported counters and resource usage. Record GPU/SKU, software versions, input/accumulator mode, tile/stages, cache state, and timing scope. Metric names depend on the installed tools and target architecture. [R10](#r10)

### 9.3 Apply the result to model execution

For a linear layer $Y=XW$ processing $T$ token rows, assume FP8 weight traffic dominates and each weight is read once:

$$
I_{\mathrm{HBM}}\approx\frac{2TKN}{KN}=2T.
$$

Single-token decode has about 2 FLOP/B. Crossing the 625 FLOP/B ridge requires at least 313 token rows in this simplified model. Prefill, large-batch GEMM, and small-batch decode therefore occupy different performance regimes on the same chip.

Attention additionally couples matrix products, softmax, and KV-cache access. FlashAttention's IO-aware tiling retains intermediate state on chip; asynchronous attention implementations overlap tensor work with normalization. They apply the same principles developed here: local state retention, hierarchical reuse, and overlapping execution engines. [R11](#r11)

## 10. Conclusion: a data-and-compute chain with explicit budgets

The concrete chain developed in this chapter is:

1. **HBM:** A/B are stored with contiguous K dimensions.
2. **TMA:** two-dimensional tensor maps deliver 16 KiB of A and 32 KiB of B per stage.
3. **SMEM:** three 48 KiB buffers use matching swizzles and descriptors.
4. **Tensor Cores:** each reference MMA has 12 KiB of unique inputs corresponding to 2,097,152 FLOPs.
5. **TMEM:** a 128 KiB FP32 accumulator persists across 64 stages.
6. **Epilogue:** strips are retrieved, scaled, and converted; 64 KiB of BF16 output is written.
7. **GPU:** 5,120 independent CTAs form 32 ideal waves across 160 SMs.
8. **Sustained throughput:** reuse reduces boundary traffic, asynchronous execution covers waits, and frequency combines with cycle throughput to determine operations per second.

With this chain, performance questions become concrete: excessive HBM bytes, insufficient L2 reuse, inefficient SMEM layout, gaps in tensor issue, or an epilogue on the critical path. Each hypothesis has a calculable budget, an identifiable hardware resource, and a discriminating experiment.

## Appendix A: Specifications, reference architecture, and assumptions

Sources checked on **2026-10-13**. The table collects the scope of the chapter's numerical claims.

GB, TB, and PFLOPS use decimal units; KiB, MiB, and GiB use binary units. Peak formulas count two floating-point operations per multiply-add.

| Item | Value or contract used | Source and scope |
|---|---|---|
| Full Blackwell Ultra architecture | 8 GPCs, 160 SMs, 640 Tensor Cores | NVIDIA architecture article; main resource model |
| Full-architecture dense/sparse FP8 | 5 / 10 PFLOPS | Same article; main calculation uses dense |
| HBM3e | Up to 288 GB, 8 TB/s | Same article; main calculation uses 8 TB/s |
| HGX B300 dense/sparse FP8 | Per GPU 4.5 / 9 PFLOPS; eight GPUs 36 / 72 PFLOPS | Technical Brief V2.1, Table 3, page 25 |
| HGX B300 memory system | Eight GPUs total 2.1 TB, 62 TB/s | Same table; average per-GPU product budget 7.75 TB/s |
| Instructions and TMEM | CC 10.3, Blackwell `tcgen05` shared/shared path | PTX, CUDA GPU list, and CUTLASS |
| Frequency example | 16,384 FLOP/cycle/SM, 1.8–2.0 GHz | Frequency-sensitivity assumption |
| Readiness example | 500 ns | Lookahead-analysis assumption |

Section 6.2 uses explicit cycle-rate/frequency assumptions to illustrate the equation; the 268.44 ns stage budget comes directly from the published full-architecture 5 PFLOPS ceiling. All performance times are analytical predictions, with hardware validation specified in Section 9. Read an actual B300's enabled SM count through `cudaGetDeviceProperties()` and its `multiProcessorCount` member, and select a supporting toolchain and applicable target such as `sm_103a`. [R4](#r4), [R13](#r13)

For deployment budgets using the HGX B300 product table, use 4.5 PFLOPS and 7.75 TB/s: the same GEMM has an ideal compute time of 610.84 microseconds, ideal HBM service time of 73.60 microseconds, and HBM ridge of 580.65 FLOP/B. The dense FP8 column matches the workload's one-byte inputs, FP32 accumulation, and tensor-wide scalar scales. Other precision and structured-sparsity modes have their own input and effective-FLOP accounting rules.

## References

<a id="r1"></a>
**[R1] NVIDIA.** [Inside NVIDIA Blackwell Ultra: The Chip Powering the AI Factory Era](https://developer.nvidia.com/blog/inside-nvidia-blackwell-ultra-the-chip-powering-the-ai-factory-era/). Chip, SM, TMEM, fifth-generation Tensor Cores, and interconnects; source of Figures 1, 2, and 3.

<a id="r2"></a>
**[R2] NVIDIA.** [Blackwell Architecture Technical Brief, V2.1](https://resources.nvidia.com/en-us-blackwell-architecture/blackwell-architecture-technical-brief). Table 3, page 25, gives HGX B300 per-server/per-GPU dense/sparse specifications.

<a id="r3"></a>
**[R3] NVIDIA.** [HGX platform and B300 specifications](https://www.nvidia.com/en-us/data-center/hgx/). Eight-GPU HGX B300 organization; the 72 PFLOPS FP8/FP6 specification is sparse, with dense at half that rate.

<a id="r4"></a>
**[R4] NVIDIA.** [PTX ISA, version 9.4 reviewed](https://docs.nvidia.com/cuda/parallel-thread-execution/index.html). Relevant sections: [Tensor Memory](https://docs.nvidia.com/cuda/parallel-thread-execution/index.html#tensor-memory), [matrix shapes](https://docs.nvidia.com/cuda/parallel-thread-execution/index.html#tcgen05-matrix-shape), [descriptors](https://docs.nvidia.com/cuda/parallel-thread-execution/index.html#tcgen05-matrix-descriptors), and [memory ordering](https://docs.nvidia.com/cuda/parallel-thread-execution/index.html#tcgen05-memory-consistency-model).

<a id="r5"></a>
**[R5] NVIDIA CUTLASS.** [Blackwell SM100 GEMMs](https://docs.nvidia.com/cutlass/latest/media/docs/cpp/blackwell_functionality.html); [Efficient GEMM](https://docs.nvidia.com/cutlass/latest/media/docs/cpp/efficient_gemm.html). Instruction types, layouts, tiling, and CTA reuse.

<a id="r6"></a>
**[R6] NVIDIA.** [NVIDIA Hopper Architecture In-Depth](https://developer.nvidia.com/blog/nvidia-hopper-architecture-in-depth/). Organizational reference for this architectural survey; background on GPC/TPC/SM hierarchy, FP8, TMA, thread-block clusters, and asynchronous transaction barriers. Hopper resource counts belong to that generation; Blackwell Ultra counts come from [R1](#r1). Source of Figure 4.

<a id="r7"></a>
**[R7] NVIDIA CUTLASS.** [Asynchronous pipelines](https://docs.nvidia.com/cutlass/latest/media/docs/cpp/pipeline.html). Producer acquire, consumer wait, release, and stage lifetime.

<a id="r8"></a>
**[R8] Colfax Research.** [Writing GEMM Kernels Using Tensor Memory for NVIDIA Blackwell GPUs](https://research.colfax-intl.com/cutlass-tutorial-writing-gemm-kernels-using-tensor-memory-for-nvidia-blackwell-gpus/). TMEM allocation, access, and epilogue implementation.

<a id="r9"></a>
**[R9] NVIDIA.** [CUDA C++ Best Practices Guide: Shared Memory](https://docs.nvidia.com/cuda/cuda-c-best-practices-guide/index.html#shared-memory). Banks, bandwidth, and conflicts.

<a id="r10"></a>
**[R10] NVIDIA.** [Nsight Compute Profiling Guide](https://docs.nvidia.com/nsight-compute/ProfilingGuide/index.html); [Nsight Systems User Guide](https://docs.nvidia.com/nsight-systems/UserGuide/index.html).

<a id="r11"></a>
**[R11] Dao et al.** [FlashAttention](https://arxiv.org/abs/2205.14135), 2022; **Shah et al.** [FlashAttention-3](https://arxiv.org/abs/2407.08608), 2024. IO-aware tiling and asynchronous attention.

<a id="r12"></a>
**[R12] Williams, Waterman, Patterson.** [Roofline: An Insightful Visual Performance Model for Floating-Point Programs and Multicore Architectures](https://www2.eecs.berkeley.edu/Pubs/TechRpts/2008/EECS-2008-134.html), 2008; subsequent CACM article, 2009, DOI: [10.1145/1498765.1498785](https://doi.org/10.1145/1498765.1498785).

<a id="r13"></a>
**[R13] NVIDIA.** [CUDA GPU Compute Capability](https://developer.nvidia.com/cuda/gpus). B300 and GB300 are listed under compute capability 10.3.

<a id="r14"></a>
**[R14] NVIDIA.** [CUDA Programming Guide: Programming Model](https://docs.nvidia.com/cuda/cuda-programming-guide/01-introduction/programming-model.html). GPU hardware model, CTA/warp/SIMT execution, clusters, and shared-memory/L1 organization.

<a id="r15"></a>
**[R15] 0向往0.** [Understanding GPU Hardware Architecture and Execution Mechanisms](https://www.cnblogs.com/timlly/p/11471507.html) (Chinese). Further reading progressing through overall organization, CPU/GPU cooperation, caches, and execution; historical graphics-GPU examples provide general architectural background.

<a id="r16"></a>
**[R16] NVIDIA.** [Blackwell Tuning Guide: Unified Shared Memory/L1/Texture Cache](https://docs.nvidia.com/cuda/blackwell-tuning-guide/index.html#unified-shared-memory-l1-texture-cache). Unified L1/texture cache, shared-memory carveout, and configuration; Ultra capacity is sourced from [R1](#r1).

<a id="r17"></a>
**[R17] Xiaobing (小兵).** [Understanding GPU Parallel Processing Through CUDA Cores, Tensor Cores, and RT Cores](https://zhuanlan.zhihu.com/p/2052240303583765347). Expository reference connecting execution-unit roles, thread indices, and matrix tiling. This chapter independently develops B300 instruction, storage, and quantitative models, using NVIDIA primary sources for hardware specifications.
