# RDNEXT_LIB=../../../../target/release/librdnext.so ruby render.rb ../../../../sdk/fixtures/invoice-request.json out.pdf
# Uses only the standard library (fiddle).
require 'fiddle'

LIB = Fiddle.dlopen(ENV.fetch('RDNEXT_LIB', 'librdnext.so'))
ENGINE_NEW  = Fiddle::Function.new(LIB['rd_engine_new'], [], Fiddle::TYPE_VOIDP)
ENGINE_FREE = Fiddle::Function.new(LIB['rd_engine_free'], [Fiddle::TYPE_VOIDP], Fiddle::TYPE_VOID)
RENDER      = Fiddle::Function.new(LIB['rd_render'],
  [Fiddle::TYPE_VOIDP, Fiddle::TYPE_VOIDP, Fiddle::TYPE_INT, Fiddle::TYPE_VOIDP, Fiddle::TYPE_VOIDP, Fiddle::TYPE_VOIDP], Fiddle::TYPE_INT)
BUFFER_FREE = Fiddle::Function.new(LIB['rd_buffer_free'], [Fiddle::TYPE_VOIDP], Fiddle::TYPE_VOID)
FORMATS = { html: 0, pdf: 1, xlsx: 2, docx: 3 }.freeze

# RdBuffer is { uint8_t *data; size_t len; } = two machine words
def render(engine, request_json, format)
  buf = Fiddle::Pointer.malloc(Fiddle::SIZEOF_VOIDP * 2, Fiddle::RUBY_FREE)
  buf[0, Fiddle::SIZEOF_VOIDP * 2] = "\0" * (Fiddle::SIZEOF_VOIDP * 2)
  rc = RENDER.call(engine, Fiddle::Pointer[request_json + "\0"], FORMATS.fetch(format), nil, nil, buf)
  data_ptr, len = buf[0, Fiddle::SIZEOF_VOIDP * 2].unpack('Q!Q!')
  bytes = len.zero? ? ''.b : Fiddle::Pointer.new(data_ptr)[0, len]
  BUFFER_FREE.call(buf)
  raise "render failed (#{rc}): #{bytes.force_encoding('UTF-8')}" unless rc.zero?
  bytes
end

input, output = ARGV
abort 'usage: ruby render.rb request.json out.(pdf|html|xlsx|docx)' unless input && output
engine = ENGINE_NEW.call
begin
  format = File.extname(output).delete('.').to_sym
  bytes = render(engine, File.read(input, encoding: 'UTF-8'), FORMATS.key?(format) ? format : :pdf)
  File.binwrite(output, bytes)
  puts "wrote #{output} (#{bytes.bytesize} bytes)"
ensure
  ENGINE_FREE.call(engine)
end
