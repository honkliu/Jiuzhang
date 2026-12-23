---
title: 第十章 - B300 GPU架构与性能分析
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

# 第十章：B300 GPU架构与性能分析

## 从 HBM 到 Tensor Core：沿一个 FP8 矩阵块理解整台 GPU

[English edition](./part-10-b300-gpu-architecture.en.md) · 前置阅读：[第七章：程序实现与计算系统](./part-7-程序实现与计算系统.md)

## 摘要

大模型计算对 GPU 提出三项相互关联的要求：用大量矩阵乘加处理权重与激活，让这些数据尽可能在靠近计算单元的位置复用，以及在计算过程中持续准备下一批输入。B300 所属的 Blackwell Ultra 架构，通过双裸片计算组织、第五代 Tensor Core、专用 Tensor Memory 和异步搬运机制共同满足这些要求。

本章先介绍完整 GPU、SM、矩阵执行与存储系统，再沿一个稠密 FP8 矩阵乘法展开 HBM 到 shared memory、Tensor Core、TMEM 和输出的完整过程。最后从指令工作量、执行单元数和时钟频率推导计算上限，并核算接近这一上限所需的带宽、数据复用和流水深度。

## 1. Blackwell Ultra 的体系结构

Blackwell Ultra 延续了 NVIDIA 数据中心 GPU 的基本组织：多个 SM 并行执行线程块，共享 GPU 级缓存和外部显存。在这个基础上，它把计算扩展到两个相互连接的裸片，并为矩阵计算配置独立的累加器存储和异步执行通路。大矩阵被分成许多局部计算块；计算块进入 SM 后，输入在局部缓冲中复用，部分和保留在片上，完成的结果再写回显存。[R1](#r1)

### 1.1 完整 GPU：双裸片、计算集群与 HBM

![NVIDIA Blackwell Ultra 官方芯片架构图：HBM 控制器、L2、GPC、NV-HBI 与外部互连](https://developer-blogs.nvidia.com/wp-content/uploads/2025/08/NVIDIA-Blackwell-Ultra-GPU-chip-png.webp)

*图 1：Blackwell Ultra 的完整芯片组织。图中的重复计算区域、L2 和 HBM 控制器共同组成一个 CUDA 设备。图源：NVIDIA，[Blackwell Ultra 架构文章，Figure 1](https://developer.nvidia.com/blog/inside-nvidia-blackwell-ultra-the-chip-powering-the-ai-factory-era/)。图片版权归 NVIDIA。*

#### 两个计算裸片组成一个 CUDA 设备

**计算裸片（compute die）** 是集成执行单元、片上存储和控制电路的硅片。Blackwell Ultra 采用 TSMC 4NP 工艺，将两个接近光刻曝光尺寸上限的计算裸片组合在同一 GPU 中，合计约 2,080 亿个晶体管。双裸片设计扩大了可以部署的计算与存储资源，同时保留一个 CUDA 设备的编程方式。[R1](#r1)

两个裸片通过 **NV-HBI（NVIDIA High-Bandwidth Interface）** 连接，接口带宽为 10 TB/s。图 1 中的计算集群、L2 和内存接口分布在两个裸片上，NV-HBI 将跨裸片访问接入统一的计算与存储系统。对软件而言，工作提交到一颗 GPU；对硬件而言，请求仍由其所在的缓存、内存接口和跨裸片通路共同服务。

**封装（package）** 将计算裸片、HBM 堆栈及其电气连接集成为一个器件，外围的模块再提供供电、散热和系统连接。软件所使用的**逻辑 GPU**是设备枚举、工作提交和设备资源管理的对象。Blackwell Ultra 的两个计算裸片属于同一逻辑 GPU；它们的物理连接由 NV-HBI 完成，而 GPU 与其他 GPU 的通信由后面的 NVLink 系统承担。

#### GPC、TPC 与 SM 的计算层级

**GPC（Graphics Processing Cluster，图形处理集群）** 是 GPU 内部组织计算资源的较大集群。GPC 内部由 **TPC（Texture Processing Cluster，纹理处理集群）** 进一步编组，TPC 包含执行线程的 **SM（Streaming Multiprocessor，流式多处理器）** 及相关功能。SM 具有自己的线程状态、指令调度和局部存储，能独立推进分配给它的线程块。GPC/TPC 保留了 NVIDIA 图形架构的历史命名，在数据中心 GPU 中同样用于描述计算层级。[R1](#r1)、[R6](#r6)

这一层级也确定了数据合作的范围。一个线程块使用其所在 SM 的局部资源；需要跨线程块合作时，thread-block cluster 把多个线程块共同放置在同一个 GPC 内，使它们能够同步并访问彼此的 shared memory。第 1.5 节介绍这一硬件支持的局部共享机制。[R14](#r14)

SM 内有两类重要的算术单元：**CUDA Core** 是执行线程级普通算术的硬件通道；**Tensor Core** 是执行矩阵乘加的专用硬件单元。它们是 SM 内并列的执行资源，分别承担不同粒度的运算。“**第五代**”表示 Tensor Core 的架构代际。第 1.2、1.3 节分别展开普通执行与矩阵执行。

存储侧的 **HBM3e（High Bandwidth Memory）** 是封装内的堆叠 DRAM，提供保存完整矩阵的容量。**HBM 控制器** 是将片上读写请求转换成 DRAM 访问操作的控制逻辑。**L2 cache（二级缓存）** 是多个 SM 共享的片上缓存，保留数据副本以减少重复的 HBM 访问。**片上互连** 在 SM、L2 和内存控制器之间传递请求与数据；NV-HBI 则承担跨计算裸片的内部连接。

#### 完整架构的资源规模

下表采用 NVIDIA 公布的 **Blackwell Ultra 完整实现**，具体 B300 产品的启用资源及性能口径见附录 A。[R1](#r1)

| 组件 | 整颗 GPU 的规模 | 在架构中的作用 |
|---|---|---|
| 计算裸片（compute die） | 2 个 | 集成计算、片上存储和接口逻辑 |
| GPC | 8 个 | 将计算资源组织为较大的集群 |
| SM | 160 个 | 驻留线程、调度指令、组织局部计算 |
| CUDA Core | 每 SM 128 个，合计 **20,480 个** | 执行线程的普通浮点与整数算术 |
| 第五代 Tensor Core | 每 SM 4 个，合计 **640 个** | 执行矩阵乘加 |
| L2 cache | GPU 级共享、物理分布式的片上缓存 | 在多个 SM 之间复用数据 |
| HBM 控制器 | 16 组 512-bit 接口，合计 8,192 bit | 调度 DRAM 访问并返回数据 |
| HBM3e | 最高 288 GB，8 TB/s | 保存大矩阵并供应整卡数据 |
| NV-HBI | 10 TB/s 裸片间接口 | 连接两个计算裸片，使其协同构成一个 GPU |

这种复制关系对应矩阵乘法的空间并行性：把一个大输出矩阵切成许多子块，每个子块称为 **tile**，多个 SM 同时计算不同 tile。每个 SM 拥有自己的执行状态和局部工作集，而多个 SM 通过 L2 与 HBM 获得公共输入。

从图 1 进入下一节的 SM 图，相当于连续放大同一套硬件。下面的层级索引标出包含关系：

```text
一个逻辑 GPU（由两个计算裸片实现）             图 1：整颗 GPU
  └─ GPC：计算集群
       └─ TPC：SM 及相关功能的中间编组
            └─ SM：线程调度与执行的基本单元    图 2：放大一个 SM
                 ├─ 调度器、寄存器、CUDA core、Tensor Core、SFU
                 └─ L1/shared memory、TMA、TMEM

多个 SM 的 global-memory 请求汇入共享的 L2 与 HBM 系统。
```

表中列出 Blackwell Ultra 已公布的资源数量。图示层级说明 GPC/TPC/SM 的包含关系，后续计算采用 160 个 SM 的完整架构模型；具体 HGX B300 产品的启用配置和性能规格另列于附录 A。

图中还有三个系统级模块。**GigaThread Engine** 是 GPU 级工作分发引擎，把待执行工作接入 GPC/SM；**MIG（Multi-Instance GPU）Control** 管理计算及相应内存资源的隔离分区；**NVDEC** 是专用视频解码引擎，为视频处理提供输入数据。它们分别负责工作分发、资源隔离和专用处理。下面进入主要承载 CUDA 计算的 SM。

### 1.2 SM 架构：线程调度与通用执行流水

![NVIDIA Blackwell Ultra SM 官方结构图，展示调度器、寄存器、Tensor Core、TMEM、TMA 与共享内存](https://developer-blogs.nvidia.com/wp-content/uploads/2025/08/Blackwell-Ultra-SM-architecture-png.webp)

*图 2：Blackwell Ultra SM。四个子分区各有指令调度、寄存器和执行资源；下方是 SM 级的 TMA 与 L1/shared-memory 资源。图源：NVIDIA，[Blackwell Ultra 架构文章，Figure 2](https://developer.nvidia.com/blog/inside-nvidia-blackwell-ultra-the-chip-powering-the-ai-factory-era/)。图片版权归 NVIDIA。*

Blackwell Ultra 的一个 SM 分成四个 **SM subpartition（SM 子分区，SMSP）**。图 2 上部是指令取得与调度资源，中部是各子分区的寄存器文件和执行单元，下部是 SM 范围内的局部存储与搬运资源。每个子分区有自己的指令调度、寄存器和算术资源，四个子分区合计提供 128 个 CUDA Core、4 个第五代 Tensor Core 和 65,536 个 32-bit 寄存器。[R1](#r1)

这种组织把高频使用的线程状态放在执行单元附近。**寄存器文件（register file）** 保存地址、循环变量和普通算术操作数，执行流水从中读取输入并写回结果。SM 级的 L1/shared memory 则为多个执行通路提供共同的局部数据空间；矩阵累加状态由专用的 TMEM 保存。寄存器文件与 TMEM 分别服务线程状态和矩阵状态，后面会展开它们的具体接口。

#### 线程块驻留与 warp 调度

**CUDA** 是 NVIDIA 的 GPU 编程平台。CPU 通过 runtime 和驱动启动 **kernel**，即由大量 GPU 线程执行的函数。一次启动的全部线程组成 **grid**，并划分为多个 **thread block**，在 PTX 中称为 **CTA（Cooperative Thread Array）**。同一 CTA 的线程在一个 SM 上执行，共享该 CTA 的 shared memory，并可进行块内同步。[R14](#r14)

SM 接纳 CTA 时，按其需求分配寄存器、shared memory 和线程执行资源。这个状态称为**驻留（residency）**。一个 SM 可以保留多个 CTA，具体数量由线程块的资源用量和硬件容量共同决定。完成的 CTA 释放资源，grid 中后续 CTA 再获得执行机会。因此，一个拥有数千个线程块的 kernel 可以在数百个 SM 上分批完成。

CTA 内每 32 个线程组成一个 **warp**。每个线程保有自己的寄存器值和执行状态，在 warp 中的位置称为 **lane**。普通算术采用 **SIMT（Single Instruction, Multiple Threads）**：一次 warp 指令对参与线程执行同一种操作，各线程使用自己的数据。分支分歧通过活跃线程集合控制相应路径的执行。[R14](#r14)

**Instruction cache（指令缓存）** 保存待执行的机器指令，**warp scheduler** 从驻留 warp 中选择依赖已满足的指令，**dispatch** 将其送入能够接收工作的执行流水。当一个 warp 等待 load 返回时，其他就绪 warp 可以继续发出指令；由于它们的寄存器状态已经保存在 SM 内，这种切换直接发生在调度层面。驻留 warp 数与硬件最大值之比称为 **occupancy**，它衡量可供调度的上下文规模；持续执行还要求其中有足够的就绪工作。[R10](#r10)、[R14](#r14)

#### CUDA Core：线程级的普通算术

**CUDA Core** 是执行普通算术的硬件执行通道。一个线程的加法、乘法或 FMA（Fused Multiply-Add，融合乘加）使用该类算术资源，输入和输出通常位于寄存器。FMA 将乘法与加法融合，并对合并的结果做一次舍入；整数通路则参与地址、索引和循环计算。Warp 指令把多个活跃线程的操作提交给执行流水，使各线程对自己的数据完成同一种运算。

以矩阵乘法（GEMM）为例，普通算术通路生成 tile 坐标和地址，处理边界，并在矩阵计算结束后执行缩放、转换等输出处理。CUDA Core 的 128 个硬件通道承接就绪指令，SM 的寄存器与调度资源则可以维持更多线程的状态，持续向这些通道提供工作。

**SFU（Special Function Unit，特殊函数单元）** 处理指数等特殊函数所需的硬件操作。Softmax 包含归约、减法、指数和归一化，因此会同时使用普通算术与特殊函数通路。Blackwell Ultra 特别增强了 attention 相关特殊函数的吞吐，使矩阵乘法之外的处理能力与更快的 Tensor Core 相匹配。[R1](#r1)

**LD/ST（Load/Store）** 执行线程的读写指令。Load 根据线程地址发出请求，将返回数据送入寄存器；store 将寄存器中的数据交给目标存储。它连接寄存器、L1/shared memory 以及下级存储系统，把线程级的计算与数据访问衔接起来。

#### 一个具体例子：128 个线程怎样执行普通乘加

先用普通 FP32 运算落实上述组织。设对数组执行仿射变换，每个线程计算一个 `y[i] = scale * x[i] + bias`。输入和输出元素各占四个字节，`scale`、`bias` 是本次计算的标量参数。下面给出 kernel 主体的 CUDA 式伪代码；`fmaf` 明确表达融合乘加：

```text
i = blockIdx.x * blockDim.x + threadIdx.x;
if (i < n)
    y[i] = fmaf(scale, x[i], bias);
```

取 `blockDim.x = 128`，一个 CTA 因而包含四个 warp。对 `blockIdx.x = 2`，在 `n >= 384` 时，其工作分配为：

| CTA 内的 warp | `threadIdx.x` | 负责的全局元素下标 | 浮点乘加主体 |
|---|---|---|---|
| 0 | 0—31 | 256—287 | 32 次 FMA，64 FLOPs |
| 1 | 32—63 | 288—319 | 32 次 FMA，64 FLOPs |
| 2 | 64—95 | 320—351 | 32 次 FMA，64 FLOPs |
| 3 | 96—127 | 352—383 | 32 次 FMA，64 FLOPs |

以 warp 0 为例，32 个 lane 各有自己的 `i`，因此各自读取一个 `x[i]`。**LD/ST 路径**将相邻线程的地址组织为内存请求；数据由缓存或 HBM 返回后进入寄存器。**普通算术路径**对每个活跃 lane 执行 FMA，将结果留在寄存器中。随后 **store 路径**把各线程的结果写到相应 `y[i]`。一次完整的 warp FMA 表达 32 次标量乘加，合计 64 FLOPs；地址计算、边界判断和数据读写分别由其他指令完成。

这个 warp 的数组访问对应 128 字节有效输入和 128 字节有效输出；相邻 lane 的地址连续，有利于合并访问。这里单独核算 `x`、`y` 的有效字节，标量参数的供给另计，实际缓存事务及 HBM 流量还取决于对齐和缓存命中。整个 CTA 的乘加主体为 128 次 FMA、256 FLOPs，其执行时间则由指令发射、算术流水和访存供给共同决定。

边界条件会改变参与计算的线程数。例如，若 `n = 300`，同一个 CTA 只处理下标 256—299：warp 0 有 32 个有效 lane，warp 1 有 12 个，另外两个 warp 没有有效输出。此时浮点主体为 44 次 FMA、88 FLOPs。**线程块规模、活跃线程数和实际计算量**由此成为三个可以分别核算的量。

这个例子也说明延迟隐藏发生在哪里。一个 warp 发出 load 后，依赖该结果的 FMA 要等待；调度器可以从它管理的其他就绪 warp 中选择工作。数据返回后，原 warp 的依赖被满足，重新获得发射机会。如果可选 warp 都在等待同一类资源，执行流水仍会出现空档。增加驻留线程提供更多候选工作，数据布局、独立任务和存储供给决定这些候选工作何时就绪。[R14](#r14)、[R17](#r17)

### 1.3 第五代 Tensor Core：FP8 矩阵执行与 Tensor Memory

**Tensor Core** 执行 **MMA（Matrix Multiply-Accumulate，矩阵乘加）**：将矩阵块 A、B 相乘并累加到结果块 C。矩阵中的多个乘法与加法由 tensor 执行路径组织，操作数可在计算多个输出元素时复用。其工作粒度由矩阵指令的形状、数据类型和布局决定。

矩阵运算具有规则的复用结构：同一个 A 元素与 B 的多个元素相乘，更新一行输出；同一个 B 元素参与多行输出的更新。Tensor Core 围绕这种结构组织乘法、操作数分发与累加，将大量标量乘加组合为矩阵级工作。普通 CUDA FMA 使用线程寄存器中的标量操作数，tensor 指令则约定整个矩阵块的形状、布局和结果位置。

通用算术通路也可以用 FMA 循环完成矩阵乘法，由软件安排输入加载和各输出元素的累加。Tensor 路径进一步把规则的矩阵布局、操作数复用和累加状态纳入专用接口。于是，同样是完成乘加，普通指令按线程的标量操作数描述工作，矩阵指令按一块输出及其输入子矩阵描述工作；第 4.2 节会把这两种粒度连接到同一个运算计数上。

#### FP8 输入与 FP32 累加

Hopper 引入了 FP8 Tensor Core 与 Transformer Engine。Blackwell Ultra 的第五代 Tensor Core 继续支持 FP8，并通过新的矩阵执行与存储接口组织更大的局部工作。本文选择 **E4M3 FP8**：每个输入元素包含 1 个符号位、4 个指数位和 3 个尾数位，占一个字节；矩阵部分和使用每元素四字节的 **FP32** 保存。[R1](#r1)、[R6](#r6)

低精度输入同时减少矩阵的存储容量和操作数传输量，较宽的累加格式则为长 K 维归约保存中间结果。**Transformer Engine** 将支持低精度的 tensor 硬件与量化、scale 管理和类型转换的软件机制结合起来，控制数值范围与精度。后面的单次 GEMM 使用已量化的 FP8 输入，并在输出阶段应用固定的标量 scale，把架构分析限定在一个明确的计算对象上。

#### TMEM 将矩阵部分和留在执行单元附近

**Tensor Memory（TMEM）** 是 Blackwell 为 tensor 执行配置的专用片上存储，具有独立的分配和读写指令。Blackwell Ultra 每 SM 提供 256 KiB TMEM，用于保存矩阵累加状态等 tensor 数据；普通线程寄存器继续承担地址、控制和通用运算。[R1](#r1)、[R4](#r4)

这种分工与分块 GEMM 的计算过程直接对应。一个输出 tile 要依次接受多批 K 方向输入，每一批都更新同一组部分和。如果部分和始终保存在 TMEM，下一次 MMA 就能继续更新已有结果；直到整个归约结束，线程才读取结果并进行输出处理。扩大输出 tile 时，主要累加状态消耗 TMEM 容量，而线程寄存器可以保留给控制及当前输出片段。

在本文采用的 **shared/shared** 路径中，A 和 B 都位于 **shared memory（SM 内由程序显式管理的暂存空间）**。矩阵指令通过**描述符（descriptor，保存操作参数的数据结构）**指定它们的地址和布局，FP32 累加器位于 TMEM。该路径的局部连接是：

```text
shared memory 中的 A、B
          |
          v
    Tensor Core 矩阵流水 <--> TMEM 中的 FP32 部分和
                                  |
                                  v
                         线程寄存器中的输出处理
```

Blackwell 通过 **PTX** 虚拟指令集中的 `tcgen05` 家族暴露这些操作。线程提交矩阵工作后，tensor 引擎异步执行；普通执行通路可以推进与当前矩阵结果无关的工作，消费者在使用结果或复用缓冲区时等待相应完成条件。这样，CUDA Core、Tensor Core 和各自的存储在一个 SM 中形成可协同推进的执行系统。第 4—7 节展开指令工作量、TMEM 分配和完整的完成时序。[R4](#r4)、[R8](#r8)

### 1.4 存储系统：寄存器、L1/shared memory、L2 与 HBM

矩阵执行不断消耗输入，数据供给因此需要分层组织。线程寄存器服务普通指令，L1/shared memory 服务单 SM 的局部访问，L2 在多个 SM 之间保留可复用数据，HBM 则容纳完整矩阵。每一级缩小的访问距离，都以相应的容量、管理方式和数据搬运开销为代价。

程序通过 **global memory（全局内存）** 地址访问完整输入和输出。本章的矩阵驻留在 HBM；对这些地址发出的请求，也可能由片上的缓存副本服务。因此，同一个 global 地址对应的数据，可以在不同访问时由不同存储层返回。Shared memory 则使用单独的地址空间，程序将选定的数据显式搬入其中。

#### 寄存器文件与线程资源分配

**Register file（寄存器文件）** 是按寄存器编号访问的片上存储。每个线程的地址、循环变量和普通算术操作数占用其中的寄存器；执行单元读取源寄存器，并把结果写回目的寄存器。四个子分区合计 65,536 个 32-bit 寄存器，即 256 KiB。一个线程块（CTA）所需的寄存器随线程数量和每线程分配量增加，因而会影响 SM 的驻留能力。

这里存在从程序变量到物理资源的映射。编译器按变量的活跃区间分配寄存器，生存期互不重叠的值可以复用同一资源；线程块驻留时，则按编译后的每线程用量及硬件分配粒度保留资源。寄存器不足导致的 **spill** 通常将部分值放入线程私有的 **local memory**，经访存指令读写。Local 描述线程私有的地址空间，其后端使用设备内存及相应缓存路径；这类溢出会增加访问流量和依赖等待。[R4](#r4)

#### Cache 的基本工作方式

在 HBM 与执行单元之间，GPU 使用 **cache（缓存）** 保留近期访问或邻近地址的数据副本。缓存由高速片上存储及查找逻辑构成，以 **cache line（缓存行）** 为单位组织数据；每行配有地址标记 tag 和有效状态，部分访问及有效性管理进一步细分到 **sector**。查找地址时，硬件根据地址定位候选位置，再比较 tag，判断目标数据是否已经存在。

存在有效数据时称为 **hit（命中）**，请求可由该层服务；不存在时称为 **miss（未命中）**，请求继续交给下一级。返回数据可按缓存策略填入该层，供后续访问复用。容量有限时，新数据需要通过 **replacement / eviction（替换 / 逐出）** 腾出位置。因此，缓存效果取决于时间局部性、空间局部性、工作集大小及访问冲突：很快再次访问同一数据，或访问同一缓存行中的邻近数据，更容易从已有副本获益。

#### L1 与 L2：两个不同的复用范围

**L1 data cache（一级数据缓存）位于每个 SM 内部。** 它靠近该 SM 的 load/store 路径，为线程的数据读取提供局部缓存服务。对采用 L1 缓存策略的普通 global load，硬件优先尝试从 L1 获得所需数据，命中时可以在 SM 内完成服务。L1 保留的是通过缓存机制管理的地址与数据副本；程序继续使用原来的 global-memory 地址访问数据。

**L2 cache（二级缓存）由多个 SM 共享。** 请求越过 L1 后，由 L2 查询是否可以提供数据；L2 未命中才需要继续访问 HBM。在一个 SM 首次读取权重 tile 后，其他 SM 请求同一地址时可能命中 L2，从而减少重复的 HBM 读取。L1 主要利用单 SM 的局部访问，L2 则提供更大范围的跨 SM 复用。这里的“一级、二级”表示缓存层次，L2 在物理上仍分布于芯片不同位置。

以启用 L1 缓存的普通 global load 为例，其逻辑服务过程为：

```text
线程发出 global 地址
  -> 本 SM 的 L1：命中则返回数据
  -> GPU 的 L2：L1 未命中时继续查询，命中则返回数据
  -> HBM 控制器与 HBM：L2 未命中时取得数据
  -> 返回线程寄存器，并按缓存策略填充缓存
```

线程发出的地址还要组织成 **memory transaction（内存事务）**。相邻且对齐的 lane 地址通过 **coalescing（合并访问）** 提高每个事务中的有效字节比例。缓存复用减少向下一级发出的请求，合并访问提高现有请求的传输效率，两者共同影响性能。

访问指令决定采用的缓存策略。PTX 的普通 `ld.ca` 表示在 L1、L2 等层次缓存，`ld.cg` 则使用 L2 层缓存并绕过 L1。跨 SM 的 global 数据一致性在 L2 层建立，各 SM 的 L1 保有自己的缓存状态；线程间的数据发布与消费使用 CUDA 内存模型规定的同步和内存序。[R4](#r4)

图 2 上方的 instruction cache 保存指令流，下方的 L1 data cache 保存程序访问的数据。本章讨论操作数供给时，L1 指后者。

#### L1 与 shared memory：共同的物理资源，两种管理方式

**Shared memory（共享内存，SMEM）** 提供由程序显式管理的局部存储。Kernel 为 tile 分配 shared 地址，安排数据搬入，决定保存多久以及何时覆盖。普通 global load 通过 global 地址查缓存；shared-memory 指令访问的是程序分配的 shared 地址，其内容和生存期由 kernel 控制。这种可控的暂存空间也称为 **scratchpad**。

Blackwell Ultra 将 L1 data / texture cache 与 shared memory 集成在每 SM 合计 **256 KiB** 的物理资源中。两者共享容量预算：运行时选择 shared-memory carveout，即划给 shared memory 的部分，其余资源用于缓存相关功能。可选配置和单 CTA 上限通过目标设备属性确认。图 2 因而将它们画在同一个框中；在程序设计中，应分别核算缓存的工作集和显式 shared tile 的容量。[R1](#r1)、[R14](#r14)、[R16](#r16)

两种管理方式适合不同的数据访问。索引表、零散输入和一般线程读取可利用自动缓存；GEMM 则能预先确定下一批矩阵 tile，适合在 shared memory 中安排稳定的布局、复用和流水缓冲。本文的 TMA 搬运以 shared-memory tile 为目的地，输入的缓存复用与显式暂存分别在 L2 和 SMEM 层分析。第 1.6 节展开这条批量数据通路。

Shared memory 使用片上 SRAM，并分成多个 **bank（存储分体）** 以并行服务请求。按常见的 32-bit 访问模型，连续的 4-byte 字分布到 32 个 bank。一个 warp 的 lane 访问分散到不同 bank 时可以并行获得服务；同一子请求中的多个不同字争用同一 bank 时，访问会拆成更多服务轮次，形成 bank conflict；读取同一字则可使用 broadcast。这里的优化对象是**同一次片上访问的地址分布**，HBM bank 的优化对象则包括 DRAM 行状态与通道调度。第 3.4 节会从字节地址计算实际映射，并解释矩阵 layout 为什么需要 swizzle。[R9](#r9)

#### HBM 与内存控制器：提供整卡容量和外部带宽

**HBM（High Bandwidth Memory，高带宽内存）** 使用高密度堆叠 DRAM，完整架构支持最高 288 GB 容量。Blackwell Ultra 公布的内存接口为 16 组 512 bit，合计 8,192 bit，提供 8 TB/s 的整卡带宽。宽接口让大量数据位并行传输，存储内部的多组 channel 与 bank 则为这些接口持续准备数据。[R1](#r1)

**HBM controller（内存控制器）** 接收片上系统发来的请求，将地址转换成相应的 DRAM 访问，安排命令与数据传输，并把结果返回缓存和计算侧。多个 SM 的请求在这一层汇集，控制器需要在可用通道、DRAM 时序和读写方向之间调度，形成持续的外部数据流。

Channel 提供数据传输接口；每个 DRAM bank 内部按行组织存储，访问时先把一行激活到 row buffer（行缓冲），再读取相应的列。同一打开行中的后续访问可以复用激活状态，换行则需要预充电和重新激活。内存控制器安排这些操作，利用多个 bank 的并发覆盖部分等待时间。HBM 的有效吞吐与请求数量、地址分布、行访问和读写调度共同相关。

至此，可以将图 1、图 2 中的存储按容量范围和管理方式归纳如下：

| 存储资源 | 物理规模或组织 | 本文 GEMM 中保存的内容 | 复用与生存期 |
|---|---|---|---|
| HBM3e | 完整架构最高 288 GB | 完整输入和输出矩阵 | 跨 kernel 的持久数据 |
| L2 | GPU 级共享缓存，物理分布在芯片上 | 被缓存的矩阵数据 | 由访问局部性及缓存替换决定 |
| L1 data / texture cache | 每 SM，与 shared memory 共用合计 256 KiB 的物理资源 | 线程访问的数据副本 | 硬件查找、填充及替换，访问受缓存策略影响 |
| Shared memory | 从上述同一物理资源中划分 | 显式缓冲的输入 tile | Kernel 分配地址并管理内容与生存期 |
| 寄存器文件 | 每 SM 65,536 个 32-bit 寄存器，合计 256 KiB | 线程状态、普通操作数、epilogue 片段 | 按线程分配，在程序各阶段使用 |
| TMEM | 每 SM 256 KiB，图中为四份 64 KiB | 矩阵累加器 | 分配给 tensor 工作，跨 reduction stage 保留 |

这套层次提供了从整卡到局部计算的多种复用：L2 支持不同 SM 重用输入，L1 缓存一个 SM 的线程访问，shared memory 支持一个 CTA 显式重用操作数 tile，TMEM 则保存整个 reduction 过程中的部分和。寄存器、shared memory 和 TMEM 各自拥有分配预算与访问接口，后面的分块设计需要同时满足这些约束。[R1](#r1)、[R4](#r4)

### 1.5 TMA 与 thread-block cluster：异步搬运和跨 SM 局部性

#### 用矩阵描述符驱动搬运

矩阵计算消耗的是二维或更高维的数据块。若由线程逐段搬运，线程需要反复生成地址、提交访问并管理目的位置；采用普通 load 后接 store 的方式时，中间数据还占用寄存器。随着 tensor 计算加快，这些辅助操作也会成为供给通路中的工作负担。

**TMA（Tensor Memory Accelerator）** 是从 Hopper 引入、在 Blackwell 中继续使用的批量搬运机制。它根据 **tensor map** 描述符中的基地址、维度、stride 和传输形状，生成一维到五维数据块的访问。线程提交 tile 坐标与目的地址后，引擎负责地址展开和数据搬运，将 global-memory 系统返回的数据写入 shared memory；反向传输可将 shared-memory 数据写回 global memory。[R4](#r4)、[R6](#r6)

这里发生了两项工作转移：地址生成由逐元素的线程计算转为描述符驱动，数据主体由搬运路径直接交付目标缓冲区。少量线程因此可以负责大块数据供给，其他线程保留寄存器和发射机会用于计算或输出处理。对 FP8 GEMM，TMA 还可以按配置的 swizzle 将数据放入适合 tensor 读取的 shared-memory 布局，连接外部连续访问与内部 bank 分布两个目标。

#### 异步事务 barrier 连接搬运与消费者

TMA 提交后，线程可以继续执行独立工作。消费者需要知道的是整块数据何时完成，因此硬件提供 **asynchronous transaction barrier（异步事务屏障）**。它同时跟踪参与线程的到达和预期事务字节的完成：线程报告自己的到达，搬运操作报告已完成的数据传输，等待者在两类条件满足后继续读取数据。[R4](#r4)、[R6](#r6)

这种屏障将“提交搬运”与“等待使用”分离。程序可以为下一批输入提交 TMA，随后执行当前批次的计算，到真正需要下一批数据时再等待。输入交付后的可见性、计算读取结束后的缓冲区归还，则共同构成 producer/consumer 协议。第 7 节用三个物理缓冲区给出完整时序。

#### Cluster 扩展一个 SM 内的共享范围

一个 CTA 通过 shared memory 复用数据。当相邻 CTA 也需要相同的矩阵块时，**thread-block cluster** 将多个 CTA 作为协作组，共同调度在一个 GPC 内的 SM 上。它们能够在 cluster 范围同步，并通过 load、store 和 atomic 访问彼此的 shared memory；这一能力称为 **distributed shared memory（分布式共享内存）**。数据仍保存在各自 SM 的局部存储中，跨 SM 访问由对应的互连服务。[R6](#r6)、[R14](#r14)

这为多 CTA 数据复用提供了显式的局部性。TMA multicast 可以将共同输入分发到 cluster 内多个 CTA 的 shared-memory 缓冲；Blackwell 的双 CTA MMA 则把一项矩阵工作扩展到两个参与 SM。两者分别改变数据分发方式和计算合作范围。具体 kernel 据此选择独立 CTA、cluster 内共享或更大的矩阵操作，并重新核算存储与同步需求。[R4](#r4)、[R5](#r5)

### 1.6 片内连接：计算单元怎样获得操作数

执行单元与 HBM 之间存在多级连接。SM 内部的通路负责寄存器读写、shared-memory 访问和 tensor 操作数供给；SM 外部的片上互连负责汇集请求，将其送到 L2 或内存控制器，并把返回数据送回目标 SM。NV-HBI 则把跨计算裸片的内部通信接入同一个逻辑 GPU。

| 功能通路 | 连接的组件 | 传递的数据与承担的工作 |
|---|---|---|
| 普通算术通路 | 寄存器文件 → CUDA/SFU 执行资源 → 寄存器文件 | 线程级操作数与算术结果 |
| 线程访存通路 | 寄存器 ↔ LD/ST ↔ L1/shared memory；global 请求继续进入 L2/HBM 路径 | 普通 load/store 的数据与访问请求 |
| 批量搬运通路 | Global-memory/L2 路径 ↔ TMA 搬运 ↔ shared memory | 按描述符指定的矩阵 tile |
| 本文的矩阵通路 | Shared memory → tensor 操作数通路 → Tensor Core ↔ TMEM | FP8 输入与 FP32 部分和 |
| 矩阵结果读取通路 | TMEM → tensor load → 寄存器 | 将矩阵累加结果交给线程处理 |
| SM 外部通路 | 多个 SM ↔ 片上互连 ↔ L2 / HBM 控制器 | 跨 SM 的存储请求、缓存复用和返回数据 |

这些通路有不同的容量、访问端口和带宽预算。寄存器读取需要相应的读端口，shared-memory 访问受 bank 分布影响，L2 与 HBM 路径承受多个 SM 的总请求。增加计算单元后，持续吞吐还取决于这些连接能否按需要的速率交付操作数。

#### 把通路串起来：一个矩阵块的输入、计算与输出

现在把图 1 和图 2 连起来。设一个 CTA 负责输出矩阵的一块区域，输入矩阵已经位于 HBM。线程首先根据 CTA 坐标和当前 K 区间确定需要的 A、B 子矩阵，然后向 **TMA（Tensor Memory Accelerator）** 提交搬运请求。TMA 利用 tensor map 中的基地址、形状和 stride 产生批量访问，目标是预先安排好的 shared-memory 缓冲区。

请求从计算侧发起，进入缓存与存储系统。L2 命中时数据由 L2 返回；未命中时，请求到达 HBM 控制器并触发 DRAM 访问，返回数据再经过片上数据通路写入目标 shared memory。TMA 承担这一批量搬运，使输入 tile 可以直接进入 shared memory，线程寄存器用于保存坐标与控制参数。[R6](#r6)

TMA 完成写入后，通过相应的完成机制让消费者知道操作数已就绪。线程据此提交 MMA，shared-memory descriptor 指定矩阵块的地址与布局，instruction descriptor 指定矩阵形状和数据类型。Tensor 执行路径按这些参数读取 A、B，在矩阵乘加中复用操作数，并更新 TMEM 内的累加器。对于一个 $m\times n\times k$ 的矩阵乘积，A 的每个元素参与 n 个输出元素的计算，B 的每个元素参与 m 个输出元素的计算；这种代数上的复用是提高计算密度的来源，后续章节再分析它对应的实际数据传输。

```text
输入：HBM / L2 -> TMA 搬运 -> shared-memory 操作数 tile
计算：shared memory -> tensor 操作数通路 -> Tensor Core
累加：Tensor Core <-> TMEM 中的 FP32 部分和
输出：TMEM -> 线程寄存器中的 epilogue -> global store -> L2 / HBM
```

沿 K 方向的下一批输入到来后，同一输出 tile 继续累加。直到全部 reduction 完成，线程才从 TMEM 读取结果，执行 epilogue，即缩放、类型转换等收尾处理，再写出 BF16 输出。这样，输入在片上被反复使用，部分和跨多条 MMA 留在片上，HBM 主要承担输入与最终输出的传输。

这条数据通路还需要一条控制通路规定缓冲区的所有权。**Descriptor** 给出操作参数，**barrier** 跟踪生产者或异步工作的完成，**fence** 建立所需的访问顺序与可见性。一个输入缓冲区经历“可写、搬运中、可读、计算消费中、可再次写入”的生存期。TMA 完成后可以开始消费，tensor 操作数读取完成后可以复用缓冲区；为相邻批次安排不同缓冲区，搬运与计算就获得了并行推进的条件。第 3—7 节将把这一过程展开到字节、指令和时间预算。

### 1.7 设备间连接：NVLink、C2C、PCIe 与网络

前面的路径位于一个逻辑 GPU 内部。把工作扩展到服务器时，首先需要确定数据属于哪一层：本 GPU 的 HBM、CPU 内存，还是另一颗 GPU 的 HBM。位置决定所经过的接口，也决定需要计入的传输预算。

#### GPU 与 GPU：NVLink 和 NVLink Switch

**NVLink 5** 是 GPU 间的高速互连。Blackwell Ultra 每 GPU 提供 18 条链路，每条双向带宽 100 GB/s，合计 1.8 TB/s。**NVLink Switch** 在 GPU 端口之间交换和转发数据，把多颗 GPU 接入共同的高速通信域。HGX B300 包含八颗 GPU，GB300 NVL72 则通过 NVLink Switch 连接 72 颗 GPU。[R1](#r1)

GPU 端口带宽描述一颗 GPU 的总通信能力，交换网络的拓扑与争用决定这些带宽如何被并发传输使用。矩阵计算中的通信通常由 collective 组织，例如 all-gather 收集分片数据，reduce-scatter 归约后保留各自分片。模型并行通过这些操作连接各 GPU 的局部计算。

每颗 GPU 都保有自己的 SM、L2 和 HBM。一个跨 GPU 的数据流从发送端的存储系统进入 NVLink，经互连拓扑抵达接收端，再由接收端的存储或计算路径使用。软件通过受支持的 peer-memory 访问、拷贝或 collective 通信组织这些传输。Tensor parallel 中的各 GPU 先完成各自的矩阵工作，再交换或归约相应结果；计算和通信由此形成更外层的流水。[R1](#r1)、[R3](#r3)

#### CPU 与 GPU：C2C 和 PCIe

在 **HGX B300** 中，八颗 B300 SXM GPU 通过 NVLink 组成高速 GPU 通信域，并通过相应主机拓扑接入 CPU 和 I/O 系统。**GB300 Grace Blackwell Ultra Superchip** 则把一个 Grace CPU 与两颗 Blackwell Ultra GPU 放在一个紧密耦合的计算模块中：CPU 配备 LPDDR5X，GPU 配备 HBM3e，二者通过 **NVLink-C2C（Chip-to-Chip）** 连接。[R1](#r1)、[R3](#r3)

![NVIDIA Grace Blackwell Ultra Superchip 实物图：Grace CPU、两个 GPU 及周围的内存](https://developer-blogs.nvidia.com/wp-content/uploads/2025/08/ConnectX-8-SuperNICs-png.webp)

*图 3：GB300 Superchip 的物理组件，用于对照 CPU/GPU 及各自的内存。图源：NVIDIA，[Blackwell Ultra 架构文章，Figure 7](https://developer.nvidia.com/blog/inside-nvidia-blackwell-ultra-the-chip-powering-the-ai-factory-era/)。图片版权归 NVIDIA。*

C2C 使 GPU 能以一致性访问方式使用 Grace 的内存，公布的带宽为 900 GB/s 双向总和。**Cache coherence（缓存一致性）** 维护参与缓存对同一地址的一致视图，程序同步建立生产者写入与消费者读取之间的顺序。统一寻址让程序通过地址表达共享数据，分配、映射及迁移策略决定这些数据最终驻留的位置。

CPU 内存由此成为容量更外层的存储，可以保存暂时未参与计算的数据，或作为分阶段装入 HBM 的来源。GPU 读取 Grace 内存时，数据经过 LPDDR5X、CPU 内存系统、C2C 和 GPU 接收路径。数据的位置决定访问所经过的硬件；第 6.4 节再计算这条路径的带宽上界。

**PCIe Gen 6** 服务主机和 I/O 互连，架构给出的 x16 接口带宽为 256 GB/s 双向总和。综合起来，NV-HBI 连接同一 GPU 的两个裸片，C2C 连接 Grace 与 GPU，NVLink 连接多颗 GPU，PCIe 接入主机及 I/O。每条链路的带宽应记在对应的数据路径上；单向传输使用该方向的有效 payload 速率，并计入协议、争用和同步开销。

#### 跨通信域：网络与完整系统的层次

**NIC / SuperNIC（网络接口）** 把计算节点接入 InfiniBand 或 Ethernet 网络，支持更大范围的分布式执行。一个完整系统因而包含多个尺度的连接：

| 尺度 | 连接的对象 | 对应通路 |
|---|---|---|
| SM 内 | 执行资源与寄存器、SMEM、TMEM | 局部操作数与结果通路 |
| GPU 内 | SM、L2、HBM 控制器及两个计算裸片 | 片上互连与 NV-HBI |
| GPU 间 | 各自拥有 HBM 的多个 GPU | NVLink / NVLink Switch |
| CPU 与 GPU、I/O | 主机内存、GPU 和外设 | 相应系统中的 C2C / PCIe |
| 通信域之间 | 计算节点或更大的系统范围 | NIC / SuperNIC 与 InfiniBand / Ethernet |

回看架构图，可以把系统读成两条相互配合的链：**控制链**将 kernel 分解成 CTA、warp 和各执行流水的工作；**数据链**将矩阵从所在存储送到局部缓冲和执行单元，再将结果交给后续计算或通信。组件的数量决定可用资源，组件之间的连接决定这些资源能以什么速率协同工作。

本章后续聚焦最内层的计算循环：在一个 GPU 内，选定一个 FP8 tile，计算它需要读取多少字节、执行多少次矩阵乘加、占用多少片上存储，以及每一级供给必须达到什么速率。多 GPU 和 CPU offload 的性能预算，都可以在这个局部模型之外继续扩展。

## 2. 固定计算对象：一个 FP8 GEMM、一个输出 tile

### 2.1 数值契约与矩阵布局

计算：

$$
D=\operatorname{round}_{\mathrm{BF16}}
\left(s_As_B\,A_{\mathrm{FP8}}B_{\mathrm{FP8}}\right).
$$

A、B 使用 E4M3 FP8，每元素一个字节；矩阵乘加使用 FP32 累加器；最终输出为 BF16，每元素两个字节。$s_A$、$s_B$ 为 tensor 级标量 scale，在 epilogue 应用。输入量化和预打包在本次 GEMM 之前完成。

选定问题规模：

$$
M=20{,}480,\qquad N=8{,}192,\qquad K=8{,}192.
$$

每个 CTA 负责 $128\times256$ 个输出元素，沿 K 方向每次处理 128 个位置。为便于地址生成，A 按行存放，B 按列存放，二者的 K 维均连续；输出 D 按行存放，同一行中相邻列的元素连续。

| 层次 | 形状 | 本章中的作用 |
|---|---|---|
| 整个 GEMM | $20{,}480\times8{,}192\times8{,}192$ | 整卡工作量 |
| CTA 输出 | $128\times256$ | 独立调度、独立累加的工作块 |
| 软件 reduction stage | $128\times256\times128$ | 一次操作数缓冲和完成跟踪的粒度 |
| MMA 指令 | $128\times256\times32$ | Blackwell `tcgen05` FP8 指令的一个合法形状 |

后文始终沿这一个对象展开。

### 2.2 从一个元素的地址到一个二维传输

设 CTA 坐标为 $(p,q)$，当前 reduction stage 为 $j$。它需要：

$$
A_j=A[128p:128(p+1),\,128j:128(j+1)],
$$

$$
B_j=B[128j:128(j+1),\,256q:256(q+1)].
$$

因为输入为单字节 FP8，A 中局部元素 $(i,k)$ 的字节地址为：

$$
\operatorname{addr}_A(i,k)
=A_{\mathrm{base}}+(128p+i)K+(128j+k).
$$

B 为 column-major，局部元素 $(k,n)$ 的地址为：

$$
\operatorname{addr}_B(k,n)
=B_{\mathrm{base}}+(256q+n)K+(128j+k).
$$

这意味着 A stage 是 **128 段、每段连续 128 字节**的数据；B stage 是 **256 段、每段连续 128 字节**的数据。相邻段的全局地址间隔为 8,192 字节。

单个 stage 的实际输入量：

$$
Q_A=128\times128=16\ \mathrm{KiB},
\qquad
Q_B=256\times128=32\ \mathrm{KiB}.
$$

TMA 的任务就是把这两个带全局 stride 的二维窗口，搬成适合矩阵指令消费的片上布局。

## 3. HBM → L2 → TMA：数据如何抵达 shared memory

### 3.1 Tensor map 将地址计算交给搬运引擎

![NVIDIA TMA 地址生成原图：tensor descriptor 与矩阵坐标生成多维内存访问](https://developer-blogs.nvidia.com/wp-content/uploads/2022/03/TMA-Address-Generation-via-Copy-Descriptor-625x238.jpg)

*图 4：TMA 根据 tensor descriptor 和坐标完成地址生成。图源：NVIDIA，[Hopper 架构文章](https://developer.nvidia.com/blog/nvidia-hopper-architecture-in-depth/)。这一机制将多维 tile 的地址生成与搬运从逐线程 load/store 中提取出来。图片版权归 NVIDIA。*

一个 TMA tensor map 记录全局基地址、维度、字节 stride、元素类型、传输 box 及目标 swizzle 等信息。Producer 提供当前 tile 的坐标和 shared-memory 目标地址，引擎根据描述符展开访问。

本例可用 K 为连续维的二维 tensor map：

| 字段 | A | B 的物理视图 |
|---|---|---|
| 全局维度，连续维在前 | `[K, M]` | `[K, N]` |
| 外层字节 stride | `K = 8192` | `K = 8192` |
| Tile box | `[128, 128]` | `[128, 256]` |
| 当前坐标 | `[128j, 128p]` | `[128j, 256q]` |
| 数据量 | 16 KiB | 32 KiB |

Tensor map 的收益有两部分。第一，少量控制指令就能描述较大传输，降低地址计算和请求发射开销。第二，数据可直接进入 SMEM，线程寄存器保留给控制与后处理。对于深度流水 kernel，减少这类临时寄存器，有助于维持合适的驻留资源。[R4](#r4)、[R6](#r6)

在固定形状 GEMM 中，A/B 的 tensor map 可以跨 CTA 复用，各 producer 只更新 tile 坐标和目标 stage。这样，描述符准备与主循环中的重复数据搬运分离。

### 3.2 L2 hit 与 HBM miss 对应两种服务时间

TMA 发出的是 global-memory 读取请求，目标存储是 shared memory。这里沿 L2 到 SMEM 的批量搬运路径分析，普通线程 load 的 L1 缓存路径已在第 1.4 节介绍。访问命中 L2 时，数据经过片上互连返回；访问未命中时，请求继续到 HBM 控制器，由 DRAM 返回后送往目标 SM。沿这条路径，同时存在：

- **请求完成延迟：** 从请求发出，到对应数据完成并可被消费的时间；
- **稳态带宽：** 大量请求持续执行时，每秒能够交付多少字节；
- **并发需求：** 为覆盖延迟，需要保持多少请求和数据在途。

对一个 tile，数据就绪还要求其各个传输完成并满足可见性条件。先在请求层面分析：设持续带宽为 $B$，用 $L$ 近似请求在该路径中的平均停留时间，则带宽—延迟积给出所需的聚合在途数据规模：

$$
Q_{\mathrm{flight}}\gtrsim BL.
$$

例如，8 TB/s 与假设的 500 ns 对应 4 MB 在途数据。这些请求分散在多个 SM、CTA 和内存队列中。带宽因而依赖充足且分布合理的并发请求。

HBM 侧的 channel/bank 并行、L2 命中率、访问事务利用率与片上互连争用，都可能改变同一段代码的有效服务时间。这里应分别测量 DRAM 字节数和 L2 流量，才能判断复用发生在哪一层。

### 3.3 TMA 将 48 KiB 数据写入一个 stage

设有三个物理 stage，每个 stage 包含 16 KiB 的 A 区和 32 KiB 的 B 区：

```text
stage 0: A0 [16 KiB] | B0 [32 KiB]
stage 1: A1 [16 KiB] | B1 [32 KiB]
stage 2: A2 [16 KiB] | B2 [32 KiB]

操作数缓冲合计：3 x 48 KiB = 144 KiB
```

每轮 producer 首先取得可以复用的 stage，然后为本轮的 full barrier 配置 **49,152 个预期字节**。A/B 两次 TMA 传输共同满足这份完成计数。等待者在完成条件满足后，获得这一轮操作数的可见性。

一个 stage 的 ready 条件可以理解为两个计数都完成：参与方到达计数满足要求，异步事务的预期字节数也全部交付。这个事件将“某线程已经发出了请求”推进为“consumer 所需的整块数据已经到达”。[R4](#r4)、[R7](#r7)

### 3.4 Shared-memory swizzle：从容量问题进入带宽问题

数据进入 SMEM 后，性能问题转为并发读能否有效分布到 bank。可以把 bank 理解为 shared-memory 内的一条存储服务通路：一个地址根据其低位映射到某个 bank，该 bank 在一次服务中提供相应数据。分散到多个 bank 的请求能够并行取得服务。

NVIDIA 常规 shared-memory 模型有 32 个 bank，连续 32-bit word 分布到连续 bank。令 $a$ 为字节地址，则常规 32-bit 访问的 bank 映射为：

$$
\operatorname{bank}(a)=\left\lfloor a/4\right\rfloor\bmod32.
$$

因此，bank 0 保存地址区间 0—3、128—131、256—259 等位置的 word，bank 1 保存 4—7、132—135 等位置的 word，依次类推。32 个 bank 表示并行划分数量，每个 bank 内部还保存大量 word。[R9](#r9)

对一次 warp 范围的 32-bit shared load，三个例子最能说明行为：

| Lane $t$ 读取的字节地址 | Bank 分布 | 服务行为 |
|---|---|---|
| $4t$ | Lane 0—31 对应 bank 0—31 | 32 个不同 word 分散到 32 个 bank |
| $128t$ | 全部对应 bank 0，但地址不同 | 同一个 bank 承担 32 个不同 word 的读取 |
| 全部为地址 0 | 全部请求同一个 word | 广播服务同地址读取 |

FP8 每元素一个字节，同一个 32-bit word 中可以容纳四个 FP8 值。实际 bank 行为需要结合 load 的宽度、线程地址和硬件子请求分解来分析。较宽向量指令可能拆成多个子请求，冲突是在相应子请求范围内判断；写入同一地址则需要程序明确其并发语义。

现在看本例为何需要 swizzle：

本例的 K 连续行长为 128 字节。考虑八行，每行读取前 16 字节，合计 32 个 32-bit word。若直接按 row-major 排列，每行起点相隔 128 字节，即 32 个 bank 的一个完整周期：

$$
\operatorname{bank}(r,c)
=\left\lfloor\frac{128r+c}{4}\right\rfloor\bmod32.
$$

八行的前四个 word 都落到 bank 0—3，形成八路竞争。

一种与 128-byte swizzle 思路一致的布局，是在每个 1,024-byte 区域内，把一行分成八个 16-byte chunk，并用行号低三位置换 chunk：

$$
\operatorname{offset}(r,c)
=128r+16\left(\left\lfloor c/16\right\rfloor
\mathbin{\mathrm{XOR}}(r\bmod8)\right)+(c\bmod16).
$$

| 行号 | 原布局：该行前 16 B 对应 bank | 置换布局：同一逻辑数据对应 bank |
|---:|---|---|
| 0 | 0—3 | 0—3 |
| 1 | 0—3 | 4—7 |
| 2 | 0—3 | 8—11 |
| 3 | 0—3 | 12—15 |
| 4 | 0—3 | 16—19 |
| 5 | 0—3 | 20—23 |
| 6 | 0—3 | 24—27 |
| 7 | 0—3 | 28—31 |

这个例子用普通 shared load 展示了 bank 分布原理。Tensor 指令的实际访问组合由其矩阵布局规则决定；实现时通过 TMA swizzle、SMEM descriptor 与 CUTLASS/CuTe layout 的一致配置来落实。[R4](#r4)、[R5](#r5)

因此，global memory 的连续性与 SMEM 的 bank 分布是两个独立的布局目标。TMA 把二者连接起来：外部以适合内存事务的顺序取数，内部以适合计算单元读取的排列落地。

## 4. Shared memory → Tensor Core：操作数怎样进入计算

### 4.1 MMA 发射时，寄存器里装的是控制信息

数据就绪后，选定的线程向 tensor 引擎发出 MMA。对于本文采用的 Blackwell shared/shared 路径，主要控制参数如下：

| 控制对象 | 参考契约 | 描述的内容 |
|---|---|---|
| A 的 SMEM descriptor | 64 bit | A 起始地址、leading/stride offset、swizzle |
| B 的 SMEM descriptor | 64 bit | B 起始地址、leading/stride offset、swizzle |
| Instruction descriptor | 32 bit | M/N、输入/累加类型、布局和运算模式 |
| Accumulator 地址 | TMEM 地址 | 本次更新的输出区域 |
| 初始累加控制 | 指令 predicate | 首次写入或继续累加 |

在 `tcgen05` descriptor 契约中，shared 地址和相关 offset 按 16-byte 粒度编码。对 `M=128、N=256`，instruction descriptor 的形状字段分别由 `M >> 4` 和 `N >> 3` 编码；FP8 类型和 FP32 目标类型由各自字段指定。[R4](#r4)

这些控制信息让矩阵引擎知道**到哪里读、按什么布局读、计算多少、写到哪里**。矩阵数据主体保存在 SMEM，累加器主体保存在 TMEM，线程只需要保留相对紧凑的控制状态。

### 4.2 一条指令组织多少乘加

参考指令执行：

$$
D_{128\times256}
\leftarrow
A_{128\times32}B_{32\times256}
+D_{128\times256}.
$$

展开到一个输出元素，其数学更新为：

$$
D_{ij}\leftarrow D_{ij}+\sum_{k=0}^{31}A_{ik}B_{kj},
\qquad 0\le i<128,\quad 0\le j<256.
$$

从输出看，32,768 个位置各累加 32 个乘积；从输入看，同一批 A/B 数据被这些输出共同使用。整块累加状态由 TMEM 区域表示，提交线程通过描述符和地址指定这份工作。软件线程的数量、矩阵输出元素的数量和内部乘加次数，因而分别由线程组织、指令形状和归约长度决定。

一次更新包含：

$$
128\times256\times32=1{,}048{,}576\ \mathrm{MAC},
$$

$$
F_{\mathrm{MMA}}=2{,}097{,}152\ \mathrm{FLOPs}.
$$

其数学结构是沿 K 方向连续做 32 次外积：一个 A 元素参与 256 个输出列的更新，一个 B 元素参与 128 个输出行的更新。Tensor 执行通路通过内部操作数分发和复用，将这份矩阵级复用转化为硬件工作。

这里有三个有用的粒度：

1. **算术粒度：** 一次乘加更新一个标量部分和。
2. **指令粒度：** MMA 一次提交一块矩阵更新，内部由流水化硬件完成。
3. **调度粒度：** CTA 持有输出 tile 的累加状态，SM 负责执行其指令流。

在所选 Blackwell 单 CTA、非 `.ws` 的稠密 FP8 指令家族中，最小合法逻辑形状为 `64 × 8 × 32`，对应 32,768 FLOPs；本例使用更大的 `128 × 256 × 32`，使单次提交承载更多工作。[R4](#r4)

### 4.3 逻辑输入与片上复用：12 KiB 数据对应约 210 万 FLOPs

一次参考 MMA 所需的唯一 A/B 元素合计：

$$
Q_{\mathrm{MMA}}=128\times32+32\times256
=12{,}288\ \mathrm{bytes}=12\ \mathrm{KiB}.
$$

输入复用强度为：

$$
I_{\mathrm{MMA}}
=\frac{2\times128\times256\times32}
{128\times32+32\times256}
=170.67\ \mathrm{FLOP/B}.
$$

如果将每次标量乘加视作独立操作，每次重新取得两个单字节输入，则逻辑输入需求合计 2 MiB。把同一矩阵块的输入充分复用后，唯一输入集合为 12 KiB，两种计数相差约 170.67 倍。

这里计算的是**算法所需的有效输入字节**。实际 SMEM 事务、内部操作数转发、格式处理以及 bank 冲突造成的额外服务，取决于具体指令与实现。后面的 48 KiB/stage 和片上供给预算均以有效 payload 为基准；用硬件计数器验证时，应将各边界的实际字节数与这个基准分别比较。

这就是 Tensor Core 高算术密度的关键：大量乘法共享同一批 A/B 数据，而大量累加共享片上的同一批部分和。

### 4.4 从一条 MMA 到一个 K stage

本例软件 stage 覆盖 128 个 K 位置。参考实现按偏移 `0、32、64、96` 发射四次 MMA，它们更新同一块累加器：

$$
D\leftarrow D+
A_{:,0:32}B_{0:32,:}+
A_{:,32:64}B_{32:64,:}+
A_{:,64:96}B_{64:96,:}+
A_{:,96:128}B_{96:128,:}.
$$

四次操作合计消费 48 KiB 输入，完成 8,388,608 FLOPs。同一 warp、相同 CTA group、相同 accumulator 地址和形状的连续 MMA，在 PTX 指定的 pipelined ordering 下维持累加依赖。这使 issuer 可以连续提交矩阵工作，把完成观察留到所需同步边界。[R4](#r4)

Blackwell 还支持 `cta_group::2` 的双 CTA MMA：两个参与 SM 合作完成更大的矩阵操作。它把操作数复用和执行范围扩展到 CTA 对，配合 cluster/TMA multicast 改变片上输入流量。本文先保持单 CTA 路径，使每一级字节数和生命周期清晰；多 CTA 方案可在同一模型上扩大 tile，并重新核算两份 SMEM 与 TMEM 资源。[R1](#r1)、[R5](#r5)

## 5. Tensor Core → TMEM → 输出：部分和怎样留在片上

### 5.1 一个累加器跨越整个 K 循环

每个 CTA 的 FP32 输出累加器大小为：

$$
S_D=128\times256\times4=131{,}072\ \mathrm{bytes}
=128\ \mathrm{KiB}.
$$

K 为 8,192，每 stage 为 128，因此该累加器跨越 64 个 stage，参考分解中共接受 256 次 MMA 更新。它从第一次乘法一直保留到最后一次归约结束。

第一次 MMA 可以使用初始累加控制，直接生成初始结果；后续 MMA 继续读取和更新当前部分和。这样，初始化工作与矩阵执行结合，整个 K 主循环也保持片上累加。

![NVIDIA PTX 中的 Tensor Memory 行列组织与地址格式](https://docs.nvidia.com/cuda/parallel-thread-execution/_images/tensor-memory-layout.png)

*图 5：Blackwell Tensor Memory 的二维组织。图源：NVIDIA [PTX ISA：Tensor Memory](https://docs.nvidia.com/cuda/parallel-thread-execution/index.html#tensor-memory)。每个单元为 32 bit，地址由 lane 与 column 组成；图示地址空间为 128 行、512 列。可分配容量采用图 2 的 Ultra SM 资源预算。图片版权归 NVIDIA。*

在这个参考契约中，TMEM 按列分配，分配量为至少 32 列的二次幂。对本例的 128 行 FP32 累加器，256 列对应 128 KiB。SMEM 的三 stage 操作数占 144 KiB，TMEM 累加器占另一份 128 KiB，两类资源分别进入驻留预算。[R4](#r4)、[R8](#r8)

### 5.2 为什么专用累加器存储重要

本例每个 CTA 完成 536,870,912 FLOPs。如果每个 stage 都把 128 KiB FP32 部分和写回并重新读入，64 个 stage 会增加大量重复流量与依赖；TMEM 使这份状态靠近矩阵执行路径，在整个主循环内复用。

同样可以从寄存器压力看这个设计：输出 tile 有 32,768 个 FP32 元素。如果一次全部装入 128 个线程，每线程仅输出数据就要保存 256 个 32-bit 值。将完整累加状态保留在 TMEM，使普通寄存器优先服务地址计算、调度和当前 epilogue 片段。

### 5.3 Epilogue 以条带形式取出结果

最终 MMA 完成后，线程通过 tensor load 从 TMEM 取回结果。一个合理的组织方式是按 64 列条带处理：

| 一个 epilogue 条带 | 数量 |
|---|---:|
| FP32 累加值 | $128\times64=8{,}192$ 个 |
| 从 TMEM 取出的数据 | 32 KiB |
| 均分给 128 线程时的值数 | 每线程 64 个 |
| 转换后的 BF16 输出 | 16 KiB |
| 完成整个 tile 所需条带 | 4 个 |

线程对当前条带乘以组合 scale，转换为 BF16，再按合并访问的布局写入 D。TMEM load 的线程/行映射、寄存器中的重排和 global store 的列连续性，共同决定 epilogue 的效率；CUTLASS/CuTe 用 copy atom 和 layout 表达这些映射。[R5](#r5)、[R8](#r8)

最终，一个 CTA 只写回 64 KiB BF16 输出。整个计算期间较大的 FP32 部分和留在片上，输出精度转换集中在最后完成。

## 6. 从计算单元与频率推导吞吐

本节首先固定计算口径。**GPU 的峰值是一组与执行路径和运算模式对应的吞吐指标**：普通 FP32 FMA、dense FP8 tensor MMA、稀疏 tensor MMA 各有自己的工作量定义和周期率。下面的矩阵主线使用 dense FP8 Tensor Core 吞吐，普通算术路径单独列示。

#### 两类执行资源的吞吐怎样计数

CUDA Core 的 FP32 FMA 峰值描述普通单精度乘加吞吐；Tensor Core 的 dense FP8 峰值描述稠密 FP8 矩阵乘加吞吐。FP8 输入、FP32 累加仍属于相应的 FP8 tensor 运算口径。本文 GEMM 的矩阵计算上限取后者，epilogue 等普通运算的时间另行计入。

两条流水重叠执行，指它们在同一段时间内推进各自的工作。同一时间窗口的实际总吞吐，可以按明确的运算计数规则相加；用两类单元的峰值之和代表总吞吐，则要求两者在这个窗口内都能持续跑满。

设 tensor 路径峰值为 **100 TFLOPS**，普通算术路径峰值为 **10 TFLOPS**；两份工作相互独立、能够并行，并且供给充分。TFLOP 表示工作量，TFLOPS 表示每秒完成的工作量。这组假设数字用于说明计数关系：

- **工作量不匹配：** 矩阵工作有 100 TFLOP，普通算术工作有 1 TFLOP。两者分别需要 1 秒和 0.1 秒。并行时总耗时为 1 秒，CUDA Core 随后空闲 0.9 秒；聚合吞吐为 **101 TFLOPS**。
- **两条路径都持续满载：** 矩阵工作仍为 100 TFLOP，普通算术工作增加到 10 TFLOP。两边都需要 1 秒，并且可以同时完成。聚合吞吐为 **110 TFLOPS**，等于两个峰值之和。

相加的是同一时间窗口内实际完成的吞吐，同时达到两个峰值是其中的特殊情况。若普通运算依赖矩阵结果，还要按数据依赖安排开始时间。

若一个混合 kernel 需要完成 $F_{\mathrm{tensor}}$ 个矩阵 FLOPs，以及 $F_{\mathrm{CUDA}}$ 个适用于所选普通浮点模式的 FLOPs，两条路径的峰值分别为 $P_{\mathrm{tensor}}$、$P_{\mathrm{CUDA}}$，则计算时间的理想下界是：

$$
T_{\mathrm{compute}}\ge
\max\left(
\frac{F_{\mathrm{tensor}}}{P_{\mathrm{tensor}}},
\frac{F_{\mathrm{CUDA}}}{P_{\mathrm{CUDA}}}
\right).
$$

最大项对应两类工作完全重叠时仍必须花费的时间。实际数据依赖、共享资源竞争和流水启动/排空会增加耗时；顺序执行的阶段还要累加各阶段时间。地址整数运算、特殊函数及数据移动，则按各自的吞吐与依赖继续计入。这样，混合 kernel 的性能由工作组成和可实现的重叠决定，而非直接使用两个独立峰值之和。

### 6.1 先建立单 SM 的周期预算

设某种指令完成 $F_{\mathrm{inst}}$ 个 FLOPs，在 SM 范围内的稳态接受间隔为 $I$ 个周期，则其可持续工作率为：

$$
r_{\mathrm{SM}}=\frac{F_{\mathrm{inst}}}{I}
\quad \mathrm{FLOP/cycle/SM}.
$$

一条操作从发射到完成的延迟记作 $L$。流水线让多个阶段同时处理不同内部工作，因此稳态吞吐由接受间隔与资源竞争决定；依赖是否允许下一条操作前进，则由指令的流水规则和可用工作决定。

对计数口径已明确的指令集合，如果同一 SM 上有多种指令流，可按它们在**共同执行时**达到的吞吐计数：

$$
r_{\mathrm{SM}}=\sum_j\lambda_jF_j.
$$

$\lambda_j$ 是第 $j$ 类指令在该混合执行状态下每 SM 每周期的持续吞吐，$F_j$ 是该类指令的 FLOPs。所有 $\lambda_j$ 必须同时满足发射、执行与存储资源约束。统计多种精度时，应标明各类工作组成；后面的 FP8 峰值推导只取相应 tensor 指令集合。

### 6.2 再扩展到整卡

对于选定的执行路径和运算模式，整卡峰值模型为：

$$
P_{\mathrm{GPU}}
=N_{\mathrm{SM}}\,r_{\mathrm{SM}}\,f_{\mathrm{SM}}.
$$

在本文的 FP8 tensor 模式下，若资料给出单个 Tensor Core 的周期率，也可写为：

$$
P_{\mathrm{GPU}}
=N_{\mathrm{SM}}N_{\mathrm{TC/SM}}
r_{\mathrm{TC}}f_{\mathrm{SM}}.
$$

使用这两个公式时，需要在 SM 级或 Tensor Core 级选择一致的计数范围。MAC 计数转换为 FLOP 计数时，一次乘加计两个操作。

作为对照，普通 FP32 算术若按每 CUDA Core 每周期接收一次 FMA 的理想口径计算，其峰值为：

$$
P_{\mathrm{CUDA,FP32}}
=N_{\mathrm{SM}}N_{\mathrm{CUDA/SM}}\,2f_{\mathrm{SM}}.
$$

使用完整架构的 160 个 SM、每 SM 128 个 CUDA Core，并假设 1.9 GHz，可得 77.824 TFLOPS。这个值属于普通 FP32 FMA 路径；下面的频率表则属于所假设的 dense FP8 tensor 路径，两个指标分别描述不同的工作能力。

以**分析假设** $r_{\mathrm{SM}}=16{,}384$ FLOP/cycle 为例，160 个 SM 的频率敏感性为：

| SM 时钟 | 周期率假设 | 理论吞吐 |
|---:|---:|---:|
| 1.8 GHz | 16,384 FLOP/cycle/SM | 4.719 PFLOPS |
| 1.9 GHz | 同上 | 4.981 PFLOPS |
| 2.0 GHz | 同上 | 5.243 PFLOPS |

在此假设下，2,097,152-FLOP 指令的 SM 稳态间隔为 128 个周期。它展示了“指令承载多少工作 → 每周期消化多少 → 时钟每秒提供多少周期”的计算关系。实际设备分析把表中的周期率和时钟替换为目标模式的文档值或测量值。

### 6.3 将 Blackwell Ultra 的 FP8 峰值转成局部供给目标

Blackwell Ultra 架构文章给出的稠密 FP8 上限为 5 PFLOPS。采用 160 个 SM、640 个 Tensor Core 的完整架构模型，归一化得到：

$$
P_{\mathrm{SM}}=\frac{5\times10^{15}}{160}
=31.25\ \mathrm{TFLOPS},
$$

$$
P_{\mathrm{TC}}=\frac{5\times10^{15}}{640}
=7.8125\ \mathrm{TFLOPS}.
$$

这两个值可以直接转成主循环预算：

$$
T_{\mathrm{stage,compute}}
=\frac{8{,}388{,}608}{31.25\times10^{12}}
=268.44\ \mathrm{ns}.
$$

因此，若每个 SM 持续达到它分担的 FP8 峰值，本例每 **268.44 ns** 就要交付下一份 48 KiB 操作数，并维持累加器流水前进。

这里最重要的结论是一个供给目标：**算力越高，每个 tile 被消费得越快，片上与片外数据路径承受的节拍要求也越严格。**

### 6.4 将带宽模型扩展到 CPU 内存

GPU 读取 Grace 内存时，持续供给能力受 LPDDR5X、C2C 单向通路和 GPU 接收能力中的最慢环节约束：

$$
B_{\mathrm{remote}}
\le\min\left(
B_{\mathrm{LPDDR}},
B_{\mathrm{C2C,direction}},
B_{\mathrm{GPU\ ingress}}
\right).
$$

反复参与高吞吐 GEMM 的热操作数受益于 HBM、L2 和 SMEM 的逐级局部化；CPU 内存提供额外容量，C2C 决定访问这一容量时的传输预算。

## 7. Load/compute overlap：用异步引擎组成稳态流水

#### 普通算术、矩阵运算与搬运的执行重叠

CUDA Core 与 Tensor Core 是不同的执行资源。在工作相互独立且依赖已满足时，两者可以在同一个 SM 内重叠执行。对本文的异步矩阵路径，线程提交 `tcgen05` MMA 后，tensor 引擎继续推进乘加，线程则可以执行不依赖该 MMA 结果的普通指令。TMA 也可以同时为另一块 shared-memory 缓冲区搬运输入。[R4](#r4)

**指令发射**是把一项工作提交给执行路径，**运算执行**则可能持续多个周期。线程先提交矩阵工作 i，再发出与它无关的普通算术 j，两个执行过程便有机会在时间上重叠；读取 i 的结果时，再等待相应完成条件。这种重叠关注两条流水的执行时间，而同一 warp 同周期能发出哪些指令属于发射能力问题。

其指令依据是 NVIDIA PTX 的 [tcgen05 异步操作与完成机制](https://docs.nvidia.com/cuda/parallel-thread-execution/index.html#tcgen05-memory-consistency-model)：`tcgen05.mma` 属于异步操作，完成由 `tcgen05.commit` 配合 mbarrier 跟踪。[Colfax 的 UMMA/TMEM 教程](https://research.colfax-intl.com/cutlass-tutorial-writing-gemm-kernels-using-tensor-memory-for-nvidia-blackwell-gpus/)进一步解释了单线程提交和独立 TMEM 如何将 MMA 与 CTA 的普通执行解耦。[R4](#r4)、[R8](#r8)

一个稳定的分块流水可形成如下分工：

| 同一时间窗口中的资源 | 正在推进的工作 | 允许重叠的条件 |
|---|---|---|
| Tensor Core | 当前 stage 的矩阵乘加 | 当前操作数已就绪，累加器已分配 |
| CUDA 算术资源 | 后续 stage 的地址、坐标或其他独立算术 | 所需寄存器已就绪，与当前 MMA 结果无依赖 |
| TMA | 后续 stage 的输入搬运 | 目标缓冲区已可写，传输已提交 |
| Warp scheduler | 发出后续指令并处理完成条件 | 存在就绪 warp 和可接收工作的执行流水 |

在 attention 流水中，Tensor Core 可以计算下一块矩阵乘法，普通算术与 SFU 则处理已完成块的 softmax。这类重叠利用不同执行资源，把不同阶段安排在不同的数据块上。[R11](#r11)

并行程度由发射能力、数据依赖和存储供给共同决定。两条路径能否同时达到各自独立峰值，需要对具体 kernel 测量；第 6 节的 100/10 TFLOPS 示例只解释计数关系。下面进一步用 producer/consumer 时序规定操作数何时可以读取、缓冲区何时可以复用。

### 7.1 三个 stage 的所有权怎样轮转

让 producer 负责 TMA，MMA issuer 负责 tensor 指令，epilogue 线程负责最终输出。第 $i$ 个逻辑 stage 使用：

$$
s=i\bmod3,\qquad
g=\left\lfloor i/3\right\rfloor.
$$

$s$ 选择物理缓冲区，$g$ 区分该缓冲区的连续使用代次。逻辑迭代沿 K 前进，三个物理缓冲区循环复用；实现使用与初始化约定一致的 barrier phase 跟踪每次交接，使等待者识别当前这一轮的完成。每个 stage 有两个方向的依赖：

- **Full：** TMA 已交付这一代的 A/B，MMA 可以消费。
- **Empty：** 这一代的 tensor 读取已经结束，TMA 可以覆盖。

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

*图 6：操作数就绪与存储归还构成两个方向的同步。箭头表示完成依赖，图中 TMA 和 tensor 执行可同时推进。*

### 7.2 三类顺序关系分别由谁保证

| 依赖 | 使用的机制 | 要保护的状态 |
|---|---|---|
| TMA 写入 → MMA 读取 | 传输完成 barrier，以及对应的可见性/顺序规则 | 当前 A/B tile |
| MMA 读取 → 下次覆盖 SMEM | Tensor completion 跟踪后发布 stage release | Shared buffer 的生命周期 |
| MMA 更新 → epilogue 读取 TMEM | 最终 tensor completion；tensor load 自身的 wait | 累加器最终值和寄存器结果 |

在 Blackwell 指令模型中，`tcgen05.commit` 将之前的 tensor 操作关联到 mbarrier 完成机制；`tcgen05.wait` 用于相应 tensor load/store 的完成观察。跨线程和跨执行 proxy 的交接，采用 PTX 规定的 tensor fence、proxy fence 与 barrier 组合。[R4](#r4)

Producer 因此可以在 tensor 引擎计算 stage 0 时填充 stage 1/2。控制线程只在真正需要等待数据或回收空间的边界停下，形成重叠的请求链。

### 7.3 区分服务时间、延迟与预取距离

先用一个简化的双引擎模型：每轮搬运和计算各占一个固定时长的服务阶段，分别为 $T_L$ 和 $T_C$，额外的请求启动、内部流水延迟及同步开销暂时省略。令 $J$ 为逻辑迭代总数，本例为 64；物理缓冲区仍为循环使用的三份。在缓冲足够、两引擎可以并行服务的条件下：

$$
T_{\mathrm{pipe}}
\approx T_L+T_C+(J-1)\max(T_L,T_C).
$$

这个公式刻画填充、稳态与排空的基本关系，较慢的服务阶段决定稳态节拍。实际引擎还存在从提交到可消费的延迟：首次数据到达影响启动时间，在途容量和预取距离决定后续能否维持节拍。若数据就绪延迟为 $L_{\mathrm{ready}}$，目标迭代间隔为 $T_{\mathrm{iter}}$，预取距离 $d$ 还需大致满足：

$$
dT_{\mathrm{iter}}\gtrsim L_{\mathrm{ready}}.
$$

以 268.44 ns 的目标节拍和假设的 500 ns 就绪延迟计算，需要至少约两次迭代的 lookahead；简单环形模型使用当前计算 stage 加两份预取 stage，共三份缓冲，即 144 KiB 操作数空间。两个提前量提供约 536.87 ns 的覆盖窗口。

三 stage 配置消耗 144 KiB，覆盖能力取决于实际 cache hit/miss 延迟和并发行为。Stage 数是带宽、延迟与资源驻留共同决定的调参量。

### 7.4 流水化与数据复用承担不同职责

若 160 个 SM 均分 8 TB/s HBM 带宽，每 SM 的核算份额为 50 GB/s。每份 48 KiB 数据需要：

$$
T_{\mathrm{stage,HBM}}
=\frac{49{,}152}{8\times10^{12}/160}
=983.04\ \mathrm{ns}.
$$

与 268.44 ns 的计算预算相比，原始 HBM 供给差距为约 3.66 倍。异步流水负责把传输等待与计算重叠；跨 CTA 的 L2 复用负责减少真正穿过 HBM 边界的字节数。两者共同作用，才可能让 tensor 引擎持续工作。

## 8. 从一个 SM 扩展到 160 个 SM

### 8.1 沿输出维度形成独立 CTA

整个矩阵产生：

$$
N_{\mathrm{CTA}}
=\frac{20{,}480}{128}\frac{8{,}192}{256}
=160\times32=5{,}120.
$$

每个 CTA 独立持有自己的输出累加器，沿 K 方向完成 64 个 stage。采用每 SM 一份活动 CTA 的简化模型，恰好形成 32 个完整 wave：

$$
\frac{5{,}120}{160}=32.
$$

每 CTA 工作量为：

$$
F_{\mathrm{CTA}}=64\times8{,}388{,}608
=536{,}870{,}912\ \mathrm{FLOPs}.
$$

按每 SM 31.25 TFLOPS 计算，一份 CTA 需要 17.180 微秒；32 个理想 wave 对应 549.76 微秒。它与整卡公式一致：

$$
T_{\mathrm{compute}}
=\frac{2MNK}{5\times10^{15}}
=549.76\ \mathrm{\mu s}.
$$

这种层次化分工让线程处理控制与片段，让 CTA 处理独立输出，让 SM 和整个 GPU 承担大规模并行。

### 8.2 CTA 顺序决定哪些数据留在 L2

同一输出 tile 行上的 32 个 CTA 共享 A；同一输出 tile 列上的 160 个 CTA 共享 B。CTA 遍历顺序选择了接近执行的工作，因此影响被复用数据留在 L2 的机会。

例如，先在较小的 M 分组中遍历 N，可以让一组 CTA 共享近期访问过的 B，同时控制 A 工作集；persistent scheduler 则在固定驻留 CTA 中持续派发新的输出 tile。实际策略需要结合 L2 容量、并行 CTA 数和双裸片的访问分布来测量。[R5](#r5)

Cluster multicast 进一步把同一份数据分发给多个 CTA 的 shared buffer。此时应按各个物理边界分别计数：一次较上层读取可能服务多个目标，但目标 SMEM 中仍需要保存各自使用的 tile。

### 8.3 完整流量核算揭示下一层瓶颈

| 整个 GEMM | 数值 |
|---|---:|
| 有效工作量 | 2,748,779,069,440 FLOPs |
| A 仅读一次 | 160 MiB |
| B 仅读一次 | 64 MiB |
| BF16 D 写一次 | 320 MiB |
| 理想 HBM 流量 | 544 MiB |
| 理想 HBM 算术强度 | 4,818.82 FLOP/B |
| 理想 HBM 服务时间，8 TB/s | 71.30 微秒 |
| 完整架构模型，5 PFLOPS 计算时间 | 549.76 微秒 |
| HGX B300 产品，4.5 PFLOPS 计算时间 | 610.84 微秒 |

理想情况下，HBM 服务时间明显小于计算时间，因而存在接近计算上界的空间。实现的关键是取得足够的跨 CTA 复用。

若每个 CTA 独立读取，A 被重复 32 次，B 被重复 160 次，输入暂存总量达到：

$$
160\ \mathrm{MiB}\times32+
64\ \mathrm{MiB}\times160
=15\ \mathrm{GiB}.
$$

计入输出后，其 HBM 性能上界约为 1.337 PFLOPS。若以完整工作量对应的 549.76 微秒为预算，总 DRAM 流量应控制在约 4.40 GB 以内。

即使 L2 已消除大量 HBM 重读，15 GiB 的 CTA 有效输入仍需由片上路径交付。对于无 multicast 的这一分解，所需的聚合有效输入供给率为：

$$
B_{\mathrm{onchip,required}}
=\frac{15\ \mathrm{GiB}}{549.76\ \mathrm{\mu s}}
\approx29.30\ \mathrm{TB/s}.
$$

这是有效 payload 需求，实际接口还承担对应事务和布局带来的服务开销。可测量的问题因此是：L2、片上互连和 SMEM 能否交付这些有效字节，各自实际处理了多少流量？SMEM 的写入与读取也应按其接口分别核算。更大的 tile、支持的多 CTA MMA 和 multicast，都可以改变片上边界的复用和流量。

### 8.4 容量、带宽与并行度要一起优化

对于每个 CTA，操作数 stage、TMEM 累加器、寄存器状态和 epilogue 缓冲，共同约束驻留：

$$
N_{\mathrm{resident}}
\le\min\left(
\left\lfloor\frac{S_{\mathrm{SMEM}}}{S_{\mathrm{CTA}}}\right\rfloor,
\left\lfloor\frac{R_{\mathrm{SM}}}{R_{\mathrm{CTA}}}\right\rfloor,
\text{TMEM limits},
\text{warp/block/cluster limits}
\right).
$$

增大 M/N tile 通常提高输入复用，同时增大累加器；增大 stage 数提高 lookahead，同时占用更多 SMEM；增加 split-K 并行度则引入部分和归约。性能最优点是这些因素的联合平衡。

## 9. 用测量闭合架构模型

### 9.1 为每个边界建立独立上界

对跨越边界 $\ell$ 的实际流量 $Q_\ell$，定义：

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

这里所有性能项都以同一个 GEMM 的矩阵工作量 $F$ 为分子。$P_{\mathrm{issue}}=F/T_{\mathrm{issue}}$，$P_{\mathrm{epilogue}}=F/T_{\mathrm{epilogue}}$，分别把提交这些矩阵工作所需的服务时间和完成输出处理所需的服务时间，折算成可比较的 GEMM 吞吐上界。实际相互依赖、无法重叠的阶段还会使总时间增加。

对于完整架构模型的 5 PFLOPS 和 8 TB/s，HBM 转折点为：

$$
I^*=\frac{5\times10^{15}}{8\times10^{12}}
=625\ \mathrm{FLOP/B}.
$$

本例单 CTA stage 为 170.67 FLOP/B，而理想整矩阵为 4,818.82 FLOP/B；两者之间的差异正是跨 CTA 复用的价值。Roofline 把这个价值转化为可以用计数器验证的字节预算。[R12](#r12)

### 9.2 按数据路径组织实验

| 验证对象 | 实验或指标 | 对应的架构问题 |
|---|---|---|
| HBM | 大于 L2 的连续工作集；实测 DRAM bytes/s | 外部供给上限 |
| L2 复用 | 改变 CTA 顺序和工作集；记录 L2 与 DRAM 字节数 | 15 GiB 输入中有多少抵达 HBM |
| TMA 与 stage | 固定 tile，扫描 stage 数；观察等待与资源使用 | 就绪延迟是否被 lookahead 覆盖 |
| SMEM 布局 | 对比合法 layout/swizzle；观察 shared 访问行为 | Bank 分布及片上交付效率 |
| Tensor 执行 | 大型、对齐的同模式 FP8 GEMM；记录 tensor 活跃度 | 目标算术路径的持续吞吐 |
| Epilogue | 单独分析 TMEM load、转换与输出流量 | 320 MiB 输出是否进入关键路径 |
| 频率与功耗 | 稳态时钟、功率及温度记录 | 周期率到每秒吞吐的转换 |

Nsight Systems 用于检查时间线，Nsight Compute 用于检查硬件计数器与资源使用。测量报告应记录具体 GPU/SKU、软件版本、输入/累加模式、tile/stage、cache 状态和计时范围。计数器名称以所安装工具与目标架构为准。[R10](#r10)

### 9.3 将结论应用到模型执行

对线性层 $Y=XW$，如果一次处理 $T$ 个 token 行，FP8 权重流量占主导且每权重读一次，则：

$$
I_{\mathrm{HBM}}\approx\frac{2TKN}{KN}=2T.
$$

单 token decode 约为 2 FLOP/B；达到 625 FLOP/B 转折点，需要在这个简化模型下复用至少 313 个 token 行。因此，prefill、大 batch GEMM 与小 batch decode 即使使用同一块芯片，也会落在完全不同的性能区域。

Attention 进一步把矩阵计算、softmax 和 KV cache 访问连接起来。FlashAttention 的 IO-aware 分块让中间量留在片上，异步 attention 实现再把 tensor 工作与归一化处理重叠；这与本文分析的“局部状态驻留 + 分层复用 + 执行引擎重叠”是一套共同原则。[R11](#r11)

## 10. 总结：一条可以逐级核算的数据与计算链

本章建立的具体链条是：

1. **HBM：** A/B 以 K 连续的布局存放。
2. **TMA：** 根据二维 tensor map，每 stage 取回 16 KiB A 和 32 KiB B。
3. **SMEM：** 三份 48 KiB 缓冲采用匹配的 swizzle 与 descriptor。
4. **Tensor Core：** 参考 MMA 的唯一输入为 12 KiB，对应 2,097,152 FLOPs。
5. **TMEM：** 128 KiB FP32 累加器跨越 64 个 stage 持续更新。
6. **Epilogue：** 分条带读取、缩放、转换，最终写回 64 KiB BF16 输出。
7. **整卡：** 5,120 个独立 CTA 形成 160 个 SM 上的 32 个理想 wave。
8. **持续吞吐：** 数据复用降低边界流量，异步流水覆盖等待，时钟与周期率共同决定最终每秒计算量。

有了这条链，性能问题就可以被具体化：是 HBM 字节太多、L2 复用不足、SMEM 布局低效、tensor 发射不连续，还是 epilogue 占据了关键路径？每个问题都对应可计算的预算、可定位的硬件资源和可验证的实验。

## 附录 A：规格、参考架构与假设

资料核对日期：**2026-10-13**。以下说明集中界定正文中数据的来源。

GB、TB 和 PFLOPS 使用十进制单位；KiB、MiB、GiB 使用二进制单位。峰值公式采用一次乘加计两个浮点操作的惯例。

| 项目 | 采用值或契约 | 来源与范围 |
|---|---|---|
| Blackwell Ultra 完整架构 | 8 GPC、160 SM、640 Tensor Core | NVIDIA 架构文章；主算例资源模型 |
| 完整架构 dense/sparse FP8 | 5 / 10 PFLOPS | 同一架构文章；主算例采用 dense |
| HBM3e | 最高 288 GB、8 TB/s | 同一架构文章；主算例采用 8 TB/s |
| HGX B300 dense/sparse FP8 | 单 GPU 4.5 / 9 PFLOPS；八 GPU 36 / 72 PFLOPS | Technical Brief V2.1，表 3，第 25 页 |
| HGX B300 内存系统 | 八 GPU 共 2.1 TB、62 TB/s | 同表；平均每 GPU 7.75 TB/s 的产品预算 |
| 指令与 TMEM | CC 10.3，Blackwell `tcgen05` shared/shared 路径 | PTX、CUDA GPU 列表与 CUTLASS |
| 示例频率表 | 16,384 FLOP/cycle/SM，1.8—2.0 GHz | 频率敏感性假设 |
| 示例就绪延迟 | 500 ns | Lookahead 分析假设 |

第 6.2 节用一组明确的周期率/频率假设演示公式；268.44 ns 的 stage 预算直接来自公布的 5 PFLOPS 完整架构上限。文中性能时间均为模型推导，实机验证按第 9 节执行。实际 B300 的可用 SM 数通过 `cudaGetDeviceProperties()` 填充的 `multiProcessorCount` 成员读取，编译选择支持目标设备的工具链和 `sm_103a` 等适用目标。[R4](#r4)、[R13](#r13)

若按 HGX B300 产品表做部署预算，使用 4.5 PFLOPS 和 7.75 TB/s：同一 GEMM 的理想计算时间为 610.84 微秒，理想 HBM 服务时间为 73.60 微秒，HBM 转折点为 580.65 FLOP/B。FP8 dense 一列与本文单字节输入、FP32 累加、tensor 级标量 scale 的工作量定义相对应；其他精度及结构化稀疏模式使用各自的输入和有效 FLOP 计数规则。

## 参考文献

<a id="r1"></a>
**[R1] NVIDIA.** [Inside NVIDIA Blackwell Ultra: The Chip Powering the AI Factory Era](https://developer.nvidia.com/blog/inside-nvidia-blackwell-ultra-the-chip-powering-the-ai-factory-era/)。芯片、SM、TMEM、第五代 Tensor Core 与互连；图 1、图 2、图 3 的出处。

<a id="r2"></a>
**[R2] NVIDIA.** [Blackwell Architecture Technical Brief，V2.1](https://resources.nvidia.com/en-us-blackwell-architecture/blackwell-architecture-technical-brief)。表 3（第 25 页）列出 HGX B300 的 per-server/per-GPU dense/sparse 规格。

<a id="r3"></a>
**[R3] NVIDIA.** [HGX 平台与 B300 产品规格](https://www.nvidia.com/en-us/data-center/hgx/)。HGX B300 八 GPU 系统组织；FP8/FP6 72 PFLOPS 为 sparse，dense 为其一半。

<a id="r4"></a>
**[R4] NVIDIA.** [PTX ISA，本章核对版本 9.4](https://docs.nvidia.com/cuda/parallel-thread-execution/index.html)。重点：[Tensor Memory](https://docs.nvidia.com/cuda/parallel-thread-execution/index.html#tensor-memory)、[矩阵形状](https://docs.nvidia.com/cuda/parallel-thread-execution/index.html#tcgen05-matrix-shape)、[descriptor](https://docs.nvidia.com/cuda/parallel-thread-execution/index.html#tcgen05-matrix-descriptors)、[内存顺序](https://docs.nvidia.com/cuda/parallel-thread-execution/index.html#tcgen05-memory-consistency-model)。

<a id="r5"></a>
**[R5] NVIDIA CUTLASS.** [Blackwell SM100 GEMMs](https://docs.nvidia.com/cutlass/latest/media/docs/cpp/blackwell_functionality.html)；[Efficient GEMM](https://docs.nvidia.com/cutlass/latest/media/docs/cpp/efficient_gemm.html)。指令类型、布局、分块与 CTA 复用。

<a id="r6"></a>
**[R6] NVIDIA.** [NVIDIA Hopper Architecture In-Depth](https://developer.nvidia.com/blog/nvidia-hopper-architecture-in-depth/)。本章架构综述的组织参照；提供 GPC/TPC/SM 层级、FP8、TMA、thread-block cluster 与异步事务 barrier 的机制背景。Hopper 的具体资源数量属于该代架构；Blackwell Ultra 数量采用 [R1](#r1)。图 4 的出处。

<a id="r7"></a>
**[R7] NVIDIA CUTLASS.** [Asynchronous pipelines](https://docs.nvidia.com/cutlass/latest/media/docs/cpp/pipeline.html)。Producer acquire、consumer wait、release 和多 stage 生命周期。

<a id="r8"></a>
**[R8] Colfax Research.** [Writing GEMM Kernels Using Tensor Memory for NVIDIA Blackwell GPUs](https://research.colfax-intl.com/cutlass-tutorial-writing-gemm-kernels-using-tensor-memory-for-nvidia-blackwell-gpus/)。TMEM 分配、访问与 epilogue 的实现解释。

<a id="r9"></a>
**[R9] NVIDIA.** [CUDA C++ Best Practices Guide：Shared Memory](https://docs.nvidia.com/cuda/cuda-c-best-practices-guide/index.html#shared-memory)。Bank、带宽与冲突的基础模型。

<a id="r10"></a>
**[R10] NVIDIA.** [Nsight Compute Profiling Guide](https://docs.nvidia.com/nsight-compute/ProfilingGuide/index.html)；[Nsight Systems User Guide](https://docs.nvidia.com/nsight-systems/UserGuide/index.html)。

<a id="r11"></a>
**[R11] Dao et al.** [FlashAttention](https://arxiv.org/abs/2205.14135)，2022；**Shah et al.** [FlashAttention-3](https://arxiv.org/abs/2407.08608)，2024。IO-aware 分块与异步 attention。

<a id="r12"></a>
**[R12] Williams, Waterman, Patterson.** [Roofline: An Insightful Visual Performance Model for Floating-Point Programs and Multicore Architectures](https://www2.eecs.berkeley.edu/Pubs/TechRpts/2008/EECS-2008-134.html)，2008；后续 CACM 论文发表于 2009，DOI：[10.1145/1498765.1498785](https://doi.org/10.1145/1498765.1498785)。

<a id="r13"></a>
**[R13] NVIDIA.** [CUDA GPU Compute Capability](https://developer.nvidia.com/cuda/gpus)。B300 与 GB300 列于 compute capability 10.3。

<a id="r14"></a>
**[R14] NVIDIA.** [CUDA Programming Guide: Programming Model](https://docs.nvidia.com/cuda/cuda-programming-guide/01-introduction/programming-model.html)。GPU 硬件模型、CTA/warp/SIMT、cluster、shared memory 与 L1 的组织。

<a id="r15"></a>
**[R15] 0向往0.** [深入理解GPU硬件架构及运行机制](https://www.cnblogs.com/timlly/p/11471507.html)。从整体架构、CPU/GPU 协作、缓存到运行机制的延伸阅读；文章使用的历史图形 GPU 实例提供通用架构背景。

<a id="r16"></a>
**[R16] NVIDIA.** [Blackwell Tuning Guide: Unified Shared Memory/L1/Texture Cache](https://docs.nvidia.com/cuda/blackwell-tuning-guide/index.html#unified-shared-memory-l1-texture-cache)。统一 L1/texture cache、shared-memory carveout 及配置机制；Ultra 容量取自 [R1](#r1)。

<a id="r17"></a>
**[R17] 小兵.** [从 CUDA Core、Tensor Core 到 RT Core，看懂 GPU 的并行处理原理](https://zhuanlan.zhihu.com/p/2052240303583765347)。从执行单元分工、线程下标到矩阵分块的讲述参照。本文另行展开 B300 的指令、存储和定量模型，硬件规格采用 NVIDIA 原始资料。
