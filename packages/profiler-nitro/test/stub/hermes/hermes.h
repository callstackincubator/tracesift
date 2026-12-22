// A stand-in for <hermes/hermes.h> so the protocol core builds on a host without the engine.
#pragma once
#include <ostream>
namespace facebook{namespace jsi{template<class T,class U> T* castInterface(U* u){return nullptr;}}
namespace hermes{struct IHermesRootAPI{void enableSamplingProfiler(double){} void disableSamplingProfiler(){} void dumpSampledTraceToStream(std::ostream&){}}; inline IHermesRootAPI* makeHermesRootAPI(){return nullptr;}}}
