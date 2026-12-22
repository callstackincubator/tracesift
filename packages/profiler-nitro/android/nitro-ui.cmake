# The module calls Hermes' root API; the engine target comes from NitroUIRuntime's CMake project.
target_include_directories(TracesiftProfiler PRIVATE
  "${CMAKE_CURRENT_LIST_DIR}/../cpp/include"
  "${NITRO_HERMES}/hermes/API" "${NITRO_HERMES}/hermes/public" "${NITRO_HERMES}/hermes/include")
target_link_libraries(TracesiftProfiler hermesvm log)
