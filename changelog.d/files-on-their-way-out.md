### Files on their way out are removed from every account on time

Large attachments wait in the server's file store until their message is sent and are then removed. The hourly clean-up could pass over accounts when several had leftover files, and needed further runs to reach them. It now goes through all of them each time. This concerns ohmail Cloud and servers that use the same kind of file store. The file store in our compose file was not affected.
